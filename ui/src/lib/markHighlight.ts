// `==highlight==` → `<mark>`: one `marked` extension, shared by the read view (`render.ts`) and the
// highlight logic that checks its own work by rendering (`highlight.ts`, `decisions.md` 2026-11-29).
// Near-standard (Obsidian); degrades to literal `==`.
import type { TokenizerAndRendererExtension } from 'marked';

export const markHighlight: TokenizerAndRendererExtension = {
  name: 'highlight',
  level: 'inline',
  start(src: string) {
    return src.indexOf('==');
  },
  tokenizer(src: string) {
    const m = /^==(?=\S)([\s\S]*?\S)==(?!=)/.exec(src);
    if (m) return { type: 'highlight', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
  },
  renderer(token) {
    return `<mark>${this.parser.parseInline(token.tokens ?? [])}</mark>`;
  },
};
