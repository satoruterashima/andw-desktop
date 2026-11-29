// jsdom ships no type declarations and no @types package is installed (no new dependency is added for tests).
// Only the surface used by html-safety.ts is declared: a pure HTML parser (no resource loading, no script execution).
declare module 'jsdom' {
  export class JSDOM {
    constructor(html?: string);
    readonly window: { readonly document: Document };
  }
}
