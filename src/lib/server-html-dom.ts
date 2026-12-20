/**
 * Zero-dependency, serverless-safe HTML document for the narrative report
 * cleanup (src/lib/report-html-cleanup.ts) when there is no browser
 * DOMParser (G.O.A.T.+ goat_generate_report_pdf on the server).
 *
 * The cleanup used to be skipped on the server, and the jsdom DOMParser
 * added in #408 crashed the whole /api/mcp function on Vercel
 * (ERR_REQUIRE_ESM loading @exodus/bytes). This file implements just the
 * DOM surface the cleanup uses, with HTML parsing / serialization that
 * matches the browser for report HTML, so the server cleanup output is
 * identical to the on-site preview.
 */

// ---------------------------------------------------------------- entities

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "\u00a9", reg: "\u00ae",
  trade: "\u2122", hellip: "\u2026", mdash: "\u2014", ndash: "\u2013", lsquo: "\u2018", rsquo: "\u2019",
  ldquo: "\u201c", rdquo: "\u201d", sbquo: "\u201a", bdquo: "\u201e", bull: "\u2022", middot: "\u00b7",
  dagger: "\u2020", Dagger: "\u2021", permil: "\u2030", prime: "\u2032", Prime: "\u2033", lsaquo: "\u2039",
  rsaquo: "\u203a", oline: "\u203e", frasl: "\u2044", euro: "\u20ac", cent: "\u00a2", pound: "\u00a3",
  yen: "\u00a5", curren: "\u00a4", sect: "\u00a7", para: "\u00b6", deg: "\u00b0", plusmn: "\u00b1",
  micro: "\u00b5", sup1: "\u00b9", sup2: "\u00b2", sup3: "\u00b3", frac14: "\u00bc", frac12: "\u00bd",
  frac34: "\u00be", times: "\u00d7", divide: "\u00f7", iexcl: "\u00a1", iquest: "\u00bf", laquo: "\u00ab",
  raquo: "\u00bb", not: "\u00ac", macr: "\u00af", acute: "\u00b4", cedil: "\u00b8", ordf: "\u00aa",
  ordm: "\u00ba", brvbar: "\u00a6", uml: "\u00a8", shy: "\u00ad", ensp: "\u2002", emsp: "\u2003",
  thinsp: "\u2009", zwnj: "\u200c", zwj: "\u200d", lrm: "\u200e", rlm: "\u200f", larr: "\u2190",
  uarr: "\u2191", rarr: "\u2192", darr: "\u2193", harr: "\u2194", lArr: "\u21d0", rArr: "\u21d2",
  hArr: "\u21d4", forall: "\u2200", part: "\u2202", exist: "\u2203", empty: "\u2205", nabla: "\u2207",
  isin: "\u2208", notin: "\u2209", prod: "\u220f", sum: "\u2211", minus: "\u2212", lowast: "\u2217",
  radic: "\u221a", prop: "\u221d", infin: "\u221e", ang: "\u2220", and: "\u2227", or: "\u2228",
  cap: "\u2229", cup: "\u222a", int: "\u222b", there4: "\u2234", sim: "\u223c", cong: "\u2245",
  asymp: "\u2248", ne: "\u2260", equiv: "\u2261", le: "\u2264", ge: "\u2265", sub: "\u2282",
  sup: "\u2283", nsub: "\u2284", sube: "\u2286", supe: "\u2287", oplus: "\u2295", otimes: "\u2297",
  perp: "\u22a5", sdot: "\u22c5", lceil: "\u2308", rceil: "\u2309", lfloor: "\u230a", rfloor: "\u230b",
  lang: "\u2329", rang: "\u232a", loz: "\u25ca", spades: "\u2660", clubs: "\u2663", hearts: "\u2665",
  diams: "\u2666", Alpha: "\u0391", Beta: "\u0392", Gamma: "\u0393", Delta: "\u0394", Epsilon: "\u0395",
  Zeta: "\u0396", Eta: "\u0397", Theta: "\u0398", Iota: "\u0399", Kappa: "\u039a", Lambda: "\u039b",
  Mu: "\u039c", Nu: "\u039d", Xi: "\u039e", Omicron: "\u039f", Pi: "\u03a0", Rho: "\u03a1",
  Sigma: "\u03a3", Tau: "\u03a4", Upsilon: "\u03a5", Phi: "\u03a6", Chi: "\u03a7", Psi: "\u03a8",
  Omega: "\u03a9", alpha: "\u03b1", beta: "\u03b2", gamma: "\u03b3", delta: "\u03b4", epsilon: "\u03b5",
  zeta: "\u03b6", eta: "\u03b7", theta: "\u03b8", iota: "\u03b9", kappa: "\u03ba", lambda: "\u03bb",
  mu: "\u03bc", nu: "\u03bd", xi: "\u03be", omicron: "\u03bf", pi: "\u03c0", rho: "\u03c1",
  sigmaf: "\u03c2", sigma: "\u03c3", tau: "\u03c4", upsilon: "\u03c5", phi: "\u03c6", chi: "\u03c7",
  psi: "\u03c8", omega: "\u03c9", thetasym: "\u03d1", upsih: "\u03d2", piv: "\u03d6", OElig: "\u0152",
  oelig: "\u0153", Scaron: "\u0160", scaron: "\u0161", Yuml: "\u0178", fnof: "\u0192", circ: "\u02c6",
  tilde: "\u02dc", check: "\u2713",
};

const WINDOWS_1252: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021,
  0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018,
  0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x98: 0x02dc,
  0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178,
};

function decodeEntities(input: string, attribute: boolean): string {
  if (!input.includes("&")) return input;
  return input.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*)(;?)/g, (match, body: string, semi: string, offset: number, whole: string) => {
    if (body[0] === "#") {
      let cp = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (WINDOWS_1252[cp] !== undefined) cp = WINDOWS_1252[cp];
      if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return "\ufffd";
      return String.fromCodePoint(cp);
    }
    if (Object.prototype.hasOwnProperty.call(NAMED, body)) {
      if (!semi && attribute) {
        const next = whole[offset + match.length];
        if (next !== undefined && /[a-zA-Z0-9=]/.test(next)) return match;
      }
      return NAMED[body];
    }
    for (let len = body.length - 1; len >= 2; len--) {
      const prefix = body.slice(0, len);
      if (Object.prototype.hasOwnProperty.call(NAMED, prefix)) {
        if (attribute) return match;
        return NAMED[prefix] + body.slice(len) + semi;
      }
    }
    return match;
  });
}

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/\u00a0/g, "&nbsp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/\u00a0/g, "&nbsp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// ---------------------------------------------------------------- nodes

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const COMMENT_NODE = 8;
const DOCUMENT_NODE = 9;
const DOCUMENT_FRAGMENT_NODE = 11;

type Parent = ServerElement | ServerDocument | ServerFragment;

abstract class ServerNode {
  abstract readonly nodeType: number;
  parentNode: Parent | null = null;

  get parentElement(): ServerElement | null {
    return this.parentNode && this.parentNode.nodeType === ELEMENT_NODE ? (this.parentNode as ServerElement) : null;
  }

  remove(): void {
    const parent = this.parentNode;
    if (!parent) return;
    const i = parent.childNodes.indexOf(this as unknown as ServerChild);
    if (i >= 0) parent.childNodes.splice(i, 1);
    this.parentNode = null;
  }
}

class ServerText extends ServerNode {
  readonly nodeType = TEXT_NODE;
  constructor(public data: string) {
    super();
  }
  splitText(offset: number): ServerText {
    const tail = new ServerText(this.data.slice(offset));
    this.data = this.data.slice(0, offset);
    const parent = this.parentNode;
    if (parent) {
      const i = parent.childNodes.indexOf(this);
      parent.childNodes.splice(i + 1, 0, tail);
      tail.parentNode = parent;
    }
    return tail;
  }
}

class ServerComment extends ServerNode {
  readonly nodeType = COMMENT_NODE;
  constructor(public data: string) {
    super();
  }
}

type ServerChild = ServerElement | ServerText | ServerComment;

class ServerStyle {
  constructor(private el: ServerElement) {}
  private get(prop: string): string {
    const css = this.el.getAttribute("style") ?? "";
    for (const decl of css.split(";")) {
      const idx = decl.indexOf(":");
      if (idx < 0) continue;
      if (decl.slice(0, idx).trim().toLowerCase() === prop) {
        return decl.slice(idx + 1).replace(/!\s*important\s*$/i, "").trim();
      }
    }
    return "";
  }
  get fontWeight(): string {
    return this.get("font-weight");
  }
}

type SimpleSelector = { tag: string | null; attrs: Array<{ name: string; value: string | null }> };

function parseSelectorList(selector: string): SimpleSelector[] {
  return selector.split(",").map((part) => {
    const s = part.trim();
    const m = /^([a-zA-Z][\w-]*|\*)?((?:\[[^\]]+\])*)$/.exec(s);
    if (!m) return { tag: "__none__", attrs: [] };
    const attrs: Array<{ name: string; value: string | null }> = [];
    const attrRe = /\[\s*([\w-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\s*\]/g;
    let a: RegExpExecArray | null;
    while ((a = attrRe.exec(m[2] ?? ""))) {
      const value = a[2] ?? a[3] ?? a[4];
      attrs.push({ name: a[1].toLowerCase(), value: value === undefined ? null : value.trim() });
    }
    const tag = m[1] && m[1] !== "*" ? m[1].toUpperCase() : null;
    return { tag, attrs };
  });
}

function matchesSelector(el: ServerElement, selectors: SimpleSelector[]): boolean {
  return selectors.some((sel) => {
    if (sel.tag === "__none__") return false;
    if (sel.tag && sel.tag !== el.tagName) return false;
    return sel.attrs.every((a) => {
      if (!el.hasAttribute(a.name)) return false;
      return a.value === null || el.getAttribute(a.name) === a.value;
    });
  });
}

class ServerParent {
  childNodes: ServerChild[] = [];

  insertBefore(node: ServerNode, ref: ServerNode | null): ServerNode {
    if (node instanceof ServerFragment) {
      for (const child of [...node.childNodes]) this.insertBefore(child, ref);
      return node;
    }
    node.remove();
    const child = node as unknown as ServerChild;
    const i = ref ? this.childNodes.indexOf(ref as unknown as ServerChild) : -1;
    if (i >= 0) this.childNodes.splice(i, 0, child);
    else this.childNodes.push(child);
    node.parentNode = this as unknown as Parent;
    return node;
  }

  appendChild(node: ServerNode): ServerNode {
    return this.insertBefore(node, null);
  }

  querySelectorAll(selector: string): ServerElement[] {
    const selectors = parseSelectorList(selector);
    const out: ServerElement[] = [];
    const walk = (parent: ServerParent) => {
      for (const child of parent.childNodes) {
        if (child.nodeType !== ELEMENT_NODE) continue;
        if (matchesSelector(child as ServerElement, selectors)) out.push(child as ServerElement);
        walk(child as ServerElement);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): ServerElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  get textContent(): string {
    let out = "";
    const walk = (parent: ServerParent) => {
      for (const child of parent.childNodes) {
        if (child.nodeType === TEXT_NODE) out += (child as ServerText).data;
        else if (child.nodeType === ELEMENT_NODE) walk(child as ServerElement);
      }
    };
    walk(this);
    return out;
  }

  get innerHTML(): string {
    return this.childNodes.map(serializeNode).join("");
  }
}

class ServerFragment extends ServerParent {
  readonly nodeType = DOCUMENT_FRAGMENT_NODE;
  parentNode: Parent | null = null;
}

class ServerElement extends ServerParent {
  readonly nodeType = ELEMENT_NODE;
  parentNode: Parent | null = null;
  readonly attributes: Array<{ name: string; value: string }> = [];
  readonly style = new ServerStyle(this);
  constructor(public readonly localName: string) {
    super();
  }
  get tagName(): string {
    return this.localName.toUpperCase();
  }
  hasAttribute(name: string): boolean {
    const n = name.toLowerCase();
    return this.attributes.some((a) => a.name === n);
  }
  getAttribute(name: string): string | null {
    const n = name.toLowerCase();
    return this.attributes.find((a) => a.name === n)?.value ?? null;
  }
  setAttribute(name: string, value: string): void {
    const n = name.toLowerCase();
    const existing = this.attributes.find((a) => a.name === n);
    if (existing) existing.value = value;
    else this.attributes.push({ name: n, value });
  }
  closest(selector: string): ServerElement | null {
    const selectors = parseSelectorList(selector);
    let node: ServerElement | null = this.tagName ? this : null;
    while (node) {
      const candidate = node;
      if (matchesSelector(candidate, selectors)) return candidate;
      node = candidate.parentElement;
    }
    return null;
  }
  get parentElement(): ServerElement | null {
    return this.parentNode && this.parentNode.nodeType === ELEMENT_NODE ? (this.parentNode as ServerElement) : null;
  }
  get ownerDocument(): ServerDocument | null {
    let node: Parent | null = this.parentNode;
    while (node && node.nodeType !== DOCUMENT_NODE) node = node.parentNode;
    return node as ServerDocument | null;
  }
  remove(): void {
    const parent = this.parentNode;
    if (!parent) return;
    const i = parent.childNodes.indexOf(this);
    if (i >= 0) parent.childNodes.splice(i, 1);
    this.parentNode = null;
  }
}

const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

function serializeNode(node: ServerChild): string {
  if (node.nodeType === TEXT_NODE) return escapeText((node as ServerText).data);
  if (node.nodeType === COMMENT_NODE) return "<!--" + (node as ServerComment).data + "-->";
  const el = node as ServerElement;
  const name = el.localName;
  let out = "<" + name;
  for (const a of el.attributes) out += " " + a.name + '="' + escapeAttr(a.value) + '"';
  out += ">";
  if (VOID_ELEMENTS.has(name)) return out;
  out += el.childNodes.map(serializeNode).join("");
  return out + "</" + name + ">";
}

class ServerTreeWalker {
  private list: ServerText[] = [];
  private index = -1;
  constructor(root: ServerParent, whatToShow: number) {
    if (whatToShow & 4) {
      const walk = (parent: ServerParent) => {
        for (const child of parent.childNodes) {
          if (child.nodeType === TEXT_NODE) this.list.push(child as ServerText);
          else if (child.nodeType === ELEMENT_NODE) walk(child as ServerElement);
        }
      };
      walk(root);
    }
  }
  nextNode(): ServerText | null {
    this.index++;
    return this.list[this.index] ?? null;
  }
}

class ServerDocument extends ServerParent {
  readonly nodeType = DOCUMENT_NODE;
  parentNode: null = null;
  body!: ServerElement;
  createElement(name: string): ServerElement {
    return new ServerElement(name.toLowerCase());
  }
  createTextNode(data: string): ServerText {
    return new ServerText(data);
  }
  createTreeWalker(root: ServerParent, whatToShow: number): ServerTreeWalker {
    return new ServerTreeWalker(root, whatToShow);
  }
}

// ---------------------------------------------------------------- parser

const FORMATTING = new Set(["a", "b", "big", "code", "em", "font", "i", "nobr", "s", "small", "strike", "strong", "tt", "u"]);
const SPECIAL = new Set([
  "address", "applet", "area", "article", "aside", "base", "basefont", "bgsound", "blockquote", "body", "br", "button",
  "caption", "center", "col", "colgroup", "dd", "details", "dir", "div", "dl", "dt", "embed", "fieldset", "figcaption",
  "figure", "footer", "form", "frame", "frameset", "h1", "h2", "h3", "h4", "h5", "h6", "head", "header", "hgroup", "hr",
  "html", "iframe", "img", "input", "keygen", "li", "link", "listing", "main", "marquee", "menu", "meta", "nav",
  "noembed", "noframes", "noscript", "object", "ol", "p", "param", "plaintext", "pre", "script", "section", "select",
  "source", "style", "summary", "table", "tbody", "td", "template", "textarea", "tfoot", "th", "thead", "title", "tr",
  "track", "ul", "wbr", "xmp",
]);
const P_CLOSERS = new Set([
  "address", "article", "aside", "blockquote", "center", "details", "dialog", "dir", "div", "dl", "fieldset",
  "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "main",
  "menu", "nav", "ol", "p", "pre", "section", "table", "ul",
]);

type Token =
  | { type: "text"; data: string }
  | { type: "comment"; data: string }
  | { type: "doctype" }
  | { type: "start"; name: string; attrs: Array<{ name: string; value: string }>; selfClosing: boolean }
  | { type: "end"; name: string };

function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = html.length;
  let text = "";
  const flushText = () => {
    if (text) tokens.push({ type: "text", data: decodeEntities(text, false) });
    text = "";
  };
  while (i < n) {
    const c = html[i];
    if (c !== "<") {
      text += c;
      i++;
      continue;
    }
    if (html.startsWith("<!--", i)) {
      flushText();
      const end = html.indexOf("-->", i + 4);
      if (end < 0) {
        tokens.push({ type: "comment", data: html.slice(i + 4) });
        i = n;
      } else {
        tokens.push({ type: "comment", data: html.slice(i + 4, end) });
        i = end + 3;
      }
      continue;
    }
    if (html.startsWith("<!", i) || html.startsWith("<?", i)) {
      flushText();
      const end = html.indexOf(">", i);
      i = end < 0 ? n : end + 1;
      continue;
    }
    const isEnd = html[i + 1] === "/";
    const nameStart = i + (isEnd ? 2 : 1);
    if (!/[a-zA-Z]/.test(html[nameStart] ?? "")) {
      text += "<";
      i++;
      continue;
    }
    flushText();
    let j = nameStart;
    while (j < n && !/[\s/>]/.test(html[j])) j++;
    const name = html.slice(nameStart, j).toLowerCase();
    const attrs: Array<{ name: string; value: string }> = [];
    let selfClosing = false;
    while (j < n) {
      while (j < n && /[\s/]/.test(html[j])) {
        if (html[j] === "/" && html[j + 1] === ">") selfClosing = true;
        j++;
      }
      if (j >= n || html[j] === ">") break;
      const aStart = j;
      while (j < n && !/[\s/>=]/.test(html[j])) j++;
      if (j === aStart) j++;
      const attrName = html.slice(aStart, j).toLowerCase();
      while (j < n && /\s/.test(html[j])) j++;
      let value = "";
      if (html[j] === "=") {
        j++;
        while (j < n && /\s/.test(html[j])) j++;
        const q = html[j];
        if (q === '"' || q === "'") {
          const end = html.indexOf(q, j + 1);
          value = end < 0 ? html.slice(j + 1) : html.slice(j + 1, end);
          j = end < 0 ? n : end + 1;
        } else {
          const vStart = j;
          while (j < n && !/[\s>]/.test(html[j])) j++;
          value = html.slice(vStart, j);
        }
      }
      if (attrName && !attrs.some((a) => a.name === attrName)) {
        attrs.push({ name: attrName, value: decodeEntities(value, true) });
      }
    }
    if (html[j] === ">") j++;
    i = j;
    if (isEnd) {
      tokens.push({ type: "end", name });
    } else {
      tokens.push({ type: "start", name, attrs, selfClosing });
      if (name === "script" || name === "style" || name === "textarea" || name === "title" || name === "xmp") {
        const close = new RegExp("</" + name + "[\\s/>]", "i");
        const rest = html.slice(i);
        const m = close.exec(rest);
        const raw = m ? rest.slice(0, m.index) : rest;
        if (raw) tokens.push({ type: "text", data: name === "textarea" || name === "title" ? decodeEntities(raw, false) : raw });
        i = !m ? n : i + m.index;
      }
      if (name === "plaintext") {
        const raw = html.slice(i);
        if (raw) tokens.push({ type: "text", data: decodeEntities(raw, false) });
        i = n;
      }
    }
  }
  flushText();
  return tokens;
}

type FormatEntry = { el: ServerElement } | { marker: true };

class TreeBuilder {
  doc = new ServerDocument();
  html: ServerElement;
  head: ServerElement;
  body: ServerElement;
  stack: ServerElement[] = [];
  active: FormatEntry[] = [];
  skipLeadingNewline = false;

  constructor() {
    this.html = this.doc.createElement("html");
    this.head = this.doc.createElement("head");
    this.body = this.doc.createElement("body");
    this.doc.appendChild(this.html);
    this.html.appendChild(this.head);
    this.html.appendChild(this.body);
    this.stack = [this.html, this.head, this.body];
    this.doc.body = this.body;
  }

  get current(): ServerElement {
    return this.stack[this.stack.length - 1];
  }

  private hasInScope(name: string, scope: Set<string>): boolean {
    for (let k = this.stack.length - 1; k >= 0; k--) {
      const t = this.stack[k].localName;
      if (t === name) return true;
      if (scope.has(t)) return false;
    }
    return false;
  }

  private hasInButtonScope(name: string) {
    return this.hasInScope(name, new Set(["html", "table", "template", "button"]));
  }

  private popUntilNameInclusive(name: string) {
    for (let k = this.stack.length - 1; k >= 0; k--) {
      const t = this.stack[k].localName;
      if (t === name) {
        this.stack.length = k;
        return;
      }
      if (t === "html" || t === "body") return;
    }
  }

  private closeP() {
    if (this.hasInButtonScope("p")) this.generateImpliedEndTags("p", true);
    if (this.hasInButtonScope("p")) this.popUntilNameInclusive("p");
  }

  private generateImpliedEndTags(except?: string, thorough = false) {
    const implied = new Set(["dd", "dt", "li", "optgroup", "option", "p", "rb", "rp", "rt", "rtc"]);
    if (thorough) ["caption", "colgroup", "tbody", "td", "tfoot", "th", "thead", "tr"].forEach((t) => implied.add(t));
    while (implied.has(this.current.localName) && this.current.localName !== except) this.stack.pop();
  }

  private clearFormattingToMarker() {
    while (this.active.length) {
      const entry = this.active.pop()!;
      if ("marker" in entry) break;
    }
  }

  private reconstruct() {
    if (!this.active.length) return;
    const last = this.active[this.active.length - 1];
    if ("marker" in last || this.stack.includes(last.el)) return;
    let k = this.active.length - 1;
    while (k > 0) {
      k--;
      const entry = this.active[k];
      if ("marker" in entry || this.stack.includes(entry.el)) {
        k++;
        break;
      }
    }
    for (; k < this.active.length; k++) {
      const entry = this.active[k] as { el: ServerElement };
      const clone = this.doc.createElement(entry.el.localName);
      for (const a of entry.el.attributes) clone.attributes.push({ ...a });
      this.current.appendChild(clone);
      this.stack.push(clone);
      this.active[k] = { el: clone };
    }
  }

  private insertElement(name: string, attrs: Array<{ name: string; value: string }>): ServerElement {
    const el = this.doc.createElement(name);
    for (const a of attrs) el.attributes.push({ ...a });
    this.current.appendChild(el);
    this.stack.push(el);
    return el;
  }

  private insertText(data: string) {
    const parent = this.current;
    const last = parent.childNodes[parent.childNodes.length - 1];
    if (last && last.nodeType === TEXT_NODE) (last as ServerText).data += data;
    else parent.appendChild(new ServerText(data));
  }

  private pushFormatting(el: ServerElement) {
    let count = 0;
    for (let k = this.active.length - 1; k >= 0; k--) {
      const entry = this.active[k];
      if ("marker" in entry) break;
      const other = entry.el;
      if (
        other.localName === el.localName &&
        other.attributes.length === el.attributes.length &&
        other.attributes.every((a) => el.getAttribute(a.name) === a.value)
      ) {
        count++;
        if (count >= 3) {
          this.active.splice(k, 1);
          break;
        }
      }
    }
    this.active.push({ el });
  }

  private adoptionAgency(subject: string) {
    for (let outer = 0; outer < 8; outer++) {
      const current = this.current;
      if (current.localName === subject && !this.active.some((e) => "el" in e && e.el === current)) {
        this.stack.pop();
        return;
      }
      let fmtIndex = -1;
      for (let k = this.active.length - 1; k >= 0; k--) {
        const entry = this.active[k];
        if ("marker" in entry) break;
        if (entry.el.localName === subject) {
          fmtIndex = k;
          break;
        }
      }
      if (fmtIndex < 0) {
        this.anyOtherEndTag(subject);
        return;
      }
      const formatting = (this.active[fmtIndex] as { el: ServerElement }).el;
      const stackIndex = this.stack.lastIndexOf(formatting);
      if (stackIndex < 0) {
        this.active.splice(fmtIndex, 1);
        return;
      }
      if (!this.hasInButtonScope(subject)) return;
      let furthestBlock: ServerElement | null = null;
      let furthestIndex = -1;
      for (let k = stackIndex + 1; k < this.stack.length; k++) {
        if (SPECIAL.has(this.stack[k].localName)) {
          furthestBlock = this.stack[k];
          furthestIndex = k;
          break;
        }
      }
      if (!furthestBlock) {
        this.stack.length = stackIndex;
        this.active.splice(fmtIndex, 1);
        return;
      }
      const commonAncestor = this.stack[stackIndex - 1];
      let bookmark = fmtIndex;
      let node = furthestBlock;
      let lastNode: ServerChild = furthestBlock;
      let nodeIndex = furthestIndex;
      for (let inner = 1; ; inner++) {
        nodeIndex--;
        node = this.stack[nodeIndex];
        if (!node || node === formatting) break;
        let activeIdx = this.active.findIndex((e) => "el" in e && e.el === node);
        if (inner > 3 && activeIdx >= 0) {
          this.active.splice(activeIdx, 1);
          activeIdx = -1;
        }
        if (activeIdx < 0) {
          const si = this.stack.lastIndexOf(node);
          if (si >= 0) this.stack.splice(si, 1);
          continue;
        }
        const replacement = this.doc.createElement(node.localName);
        for (const a of node.attributes) replacement.attributes.push({ ...a });
        this.active[activeIdx] = { el: replacement };
        const si = this.stack.lastIndexOf(node);
        if (si >= 0) this.stack[si] = replacement;
        node = replacement;
        if (lastNode === furthestBlock) bookmark = activeIdx + 1;
        lastNode.remove();
        node.appendChild(lastNode);
        lastNode = node;
      }
      lastNode.remove();
      commonAncestor.appendChild(lastNode);
      const clone = this.doc.createElement(formatting.localName);
      for (const a of formatting.attributes) clone.attributes.push({ ...a });
      while (furthestBlock.childNodes.length) clone.appendChild(furthestBlock.childNodes[0] as unknown as ServerNode);
      furthestBlock.appendChild(clone);
      const fmtNow = this.active.findIndex((e) => "el" in e && e.el === formatting);
      if (fmtNow >= 0) this.active.splice(fmtNow, 1);
      const bm = Math.min(bookmark > fmtNow && fmtNow >= 0 ? bookmark - 1 : bookmark, this.active.length);
      this.active.splice(bm, 0, { el: clone });
      const fs = this.stack.lastIndexOf(formatting);
      if (fs >= 0) this.stack.splice(fs, 1);
      const fb = this.stack.lastIndexOf(furthestBlock);
      this.stack.splice(fb + 1, 0, clone);
    }
  }

  private anyOtherEndTag(name: string) {
    for (let k = this.stack.length - 1; k >= 0; k--) {
      const node = this.stack[k];
      if (node.localName === name) {
        this.generateImpliedEndTags(name);
        const idx = this.stack.lastIndexOf(node);
        if (idx >= 0) this.stack.length = idx;
        return;
      }
      if (SPECIAL.has(node.localName)) return;
    }
  }

  private inTableSection(): string | null {
    for (let k = this.stack.length - 1; k >= 0; k--) {
      const t = this.stack[k].localName;
      if (t === "tbody" || t === "thead" || t === "tfoot") return t;
      if (t === "html" || t === "table" || t === "template") return null;
    }
    return null;
  }

  private clearToTableContext() {
    while (!["table", "template", "html"].includes(this.current.localName)) this.stack.pop();
  }
  private clearToTableBodyContext() {
    while (!["tbody", "tfoot", "thead", "template", "html"].includes(this.current.localName)) this.stack.pop();
  }
  private clearToTableRowContext() {
    while (!["tr", "template", "html"].includes(this.current.localName)) this.stack.pop();
  }

  private startTag(name: string, attrs: Array<{ name: string; value: string }>) {
    if (name === "html") {
      for (const a of attrs) if (!this.html.hasAttribute(a.name)) this.html.setAttribute(a.name, a.value);
      return;
    }
    if (name === "head") return;
    if (name === "body") {
      for (const a of attrs) if (!this.body.hasAttribute(a.name)) this.body.setAttribute(a.name, a.value);
      return;
    }
    switch (name) {
      case "area": case "base": case "col": case "link": case "meta": case "param": case "source": case "track":
      case "br": case "img": case "embed": case "wbr": case "input":
        this.reconstruct();
        this.insertElement(name, attrs);
        this.stack.pop();
        return;
      case "hr":
        this.closeP();
        this.insertElement(name, attrs);
        this.stack.pop();
        return;
      case "p":
        this.closeP();
        this.insertElement(name, attrs);
        return;
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6":
        this.closeP();
        if (/^h[1-6]$/.test(this.current.localName)) this.stack.pop();
        this.insertElement(name, attrs);
        return;
      case "li": {
        for (let k = this.stack.length - 1; k >= 0; k--) {
          const node = this.stack[k];
          if (node.localName === "li") {
            this.generateImpliedEndTags("li");
            this.popUntilNameInclusive("li");
            break;
          }
          if (SPECIAL.has(node.localName) && !["address", "div", "p"].includes(node.localName)) break;
        }
        this.closeP();
        this.insertElement(name, attrs);
        return;
      }
      case "dd":
      case "dt": {
        for (let k = this.stack.length - 1; k >= 0; k--) {
          const node = this.stack[k];
          if (node.localName === "dd" || node.localName === "dt") {
            this.generateImpliedEndTags(node.localName);
            this.popUntilNameInclusive(node.localName);
            break;
          }
          if (SPECIAL.has(node.localName) && !["address", "div", "p"].includes(node.localName)) break;
        }
        this.closeP();
        this.insertElement(name, attrs);
        return;
      }
      case "table":
        this.closeP();
        this.insertElement(name, attrs);
        return;
      case "caption":
        this.clearToTableContext();
        this.active.push({ marker: true });
        this.insertElement(name, attrs);
        return;
      case "colgroup":
        this.clearToTableContext();
        this.insertElement(name, attrs);
        return;
      case "col":
        return;
      case "tbody":
      case "thead":
      case "tfoot":
        this.clearToTableContext();
        this.insertElement(name, attrs);
        return;
      case "tr":
        if (!this.inTableSection()) {
          this.clearToTableContext();
          this.insertElement("tbody", []);
        } else {
          this.clearToTableBodyContext();
        }
        this.insertElement(name, attrs);
        return;
      case "td":
      case "th": {
        if (!this.stack.some((e) => e.localName === "tr")) {
          this.startTag("tr", []);
        }
        this.clearToTableRowContext();
        this.insertElement(name, attrs);
        this.active.push({ marker: true });
        return;
      }
      case "option":
        if (this.current.localName === "option") this.stack.pop();
        this.reconstruct();
        this.insertElement(name, attrs);
        return;
      case "optgroup":
        if (this.current.localName === "option") this.stack.pop();
        if (this.current.localName === "optgroup") this.stack.pop();
        this.reconstruct();
        this.insertElement(name, attrs);
        return;
      case "button":
        if (this.hasInScope("button", new Set(["html", "table", "template", "button"]))) {
          this.generateImpliedEndTags();
          this.popUntilNameInclusive("button");
        }
        this.reconstruct();
        this.insertElement(name, attrs);
        return;
      case "a": {
        for (let k = this.active.length - 1; k >= 0; k--) {
          const entry = this.active[k];
          if ("marker" in entry) break;
          if (entry.el.localName === "a") {
            this.adoptionAgency("a");
            const ai = this.active.findIndex((e) => "el" in e && e.el === entry.el);
            if (ai >= 0) this.active.splice(ai, 1);
            const si = this.stack.lastIndexOf(entry.el);
            if (si >= 0) this.stack.splice(si, 1);
            break;
          }
        }
        this.reconstruct();
        const el = this.insertElement(name, attrs);
        this.pushFormatting(el);
        return;
      }
      case "nobr":
        this.reconstruct();
        if (this.hasInScope("nobr", new Set(["html", "table", "template", "button"]))) {
          this.adoptionAgency("nobr");
          this.reconstruct();
        }
        {
          const el = this.insertElement(name, attrs);
          this.pushFormatting(el);
        }
        return;
      case "form":
        this.closeP();
        this.insertElement(name, attrs);
        return;
      default:
        break;
    }
    if (FORMATTING.has(name)) {
      this.reconstruct();
      const el = this.insertElement(name, attrs);
      this.pushFormatting(el);
      return;
    }
    if (P_CLOSERS.has(name)) this.closeP();
    this.reconstruct();
    this.insertElement(name, attrs);
    if (name === "pre" || name === "listing" || name === "textarea") this.skipLeadingNewline = true;
  }

  private endTag(name: string) {
    if (name === "body" || name === "html" || name === "head") return;
    if (name === "br") {
      this.startTag("br", []);
      return;
    }
    if (name === "p") {
      if (!this.hasInButtonScope("p")) this.insertElement("p", []);
      this.closeP();
      return;
    }
    if (name === "li" || name === "dd" || name === "dt") {
      const scope = name === "li" ? new Set(["ol", "ul"]) : new Set<string>();
      let found = false;
      for (let k = this.stack.length - 1; k >= 0; k--) {
        const t = this.stack[k].localName;
        if (t === name) { found = true; break; }
        if (scope.has(t) || (SPECIAL.has(t) && t !== "address" && t !== "div" && t !== "p")) break;
      }
      if (found) {
        this.generateImpliedEndTags(name);
        this.popUntilNameInclusive(name);
      }
      return;
    }
    if (/^h[1-6]$/.test(name)) {
      let found = false;
      for (let k = this.stack.length - 1; k >= 0; k--) {
        const t = this.stack[k].localName;
        if (/^h[1-6]$/.test(t)) { found = true; break; }
        if (SPECIAL.has(t)) break;
      }
      if (found) {
        this.generateImpliedEndTags();
        while (!/^h[1-6]$/.test(this.current.localName)) this.stack.pop();
        this.stack.pop();
      }
      return;
    }
    if (FORMATTING.has(name)) {
      this.adoptionAgency(name);
      return;
    }
    if (name === "table") {
      if (this.hasInScope("table", new Set(["html", "table", "template"]))) {
        while (this.current.localName !== "table") this.stack.pop();
        this.stack.pop();
      }
      return;
    }
    if (name === "tbody" || name === "thead" || name === "tfoot") {
      this.clearToTableBodyContext();
      if (this.current.localName === name) this.stack.pop();
      return;
    }
    if (name === "tr") {
      if (this.stack.some((e) => e.localName === "tr")) {
        this.clearToTableRowContext();
        if (this.current.localName === "tr") this.stack.pop();
      }
      return;
    }
    if (name === "td" || name === "th") {
      let found = false;
      for (let k = this.stack.length - 1; k >= 0; k--) {
        const t = this.stack[k].localName;
        if (t === name) { found = true; break; }
        if (t === "html" || t === "table" || t === "template") break;
      }
      if (found) {
        this.generateImpliedEndTags(name);
        while (this.current.localName !== name && this.stack.length > 1) this.stack.pop();
        this.stack.pop();
        this.clearFormattingToMarker();
      }
      return;
    }
    if (name === "caption") {
      if (this.hasInScope("caption", new Set(["html", "table", "template"]))) {
        this.generateImpliedEndTags();
        while (this.current.localName !== "caption" && this.stack.length > 1) this.stack.pop();
        this.stack.pop();
        this.clearFormattingToMarker();
      }
      return;
    }
    this.anyOtherEndTag(name);
  }

  parse(html: string) {
    for (const token of tokenize(html)) {
      if (token.type === "text") {
        let data = token.data;
        if (this.skipLeadingNewline) {
          this.skipLeadingNewline = false;
          if (data.startsWith("\n")) data = data.slice(1);
        }
        if (!data) continue;
        const cur = this.current.localName;
        if (["table", "tbody", "thead", "tfoot", "tr", "colgroup"].includes(cur) && /^[\t\n\f\r ]*$/.test(data)) continue;
        if (!(cur === "textarea" || cur === "title")) this.reconstruct();
        this.insertText(data);
        continue;
      }
      this.skipLeadingNewline = false;
      if (token.type === "comment") {
        this.current.appendChild(new ServerComment(token.data));
        continue;
      }
      if (token.type === "doctype") continue;
      if (token.type === "start") {
        this.startTag(token.name, token.attrs);
        continue;
      }
      this.endTag(token.name);
    }
  }
}

/** Parse like new DOMParser().parseFromString(html, "text/html"). */
export function parseServerHtmlDocument(html: string): Document {
  const builder = new TreeBuilder();
  builder.parse(html);
  return builder.doc as unknown as Document;
}
