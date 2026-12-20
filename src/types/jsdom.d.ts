// jsdom ships no bundled types; only the DOMParser constructor is used
// (src/lib/mcp/server-dom-parser.ts).
declare module "jsdom" {
  export class JSDOM {
    constructor(html?: string);
    window: { DOMParser: unknown };
  }
}
