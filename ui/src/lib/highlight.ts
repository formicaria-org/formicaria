// **Highlights** (`decisions.md` 2026-11-29, *a highlight is `==words==` in the document's own note*).
//
// A highlight is plain Markdown in the note's text — `==the words==`, drawn as `<mark>` by the reader
// (`render.ts`) and the editor alike, and read the same by Obsidian. Nothing else stores it: no id,
// no side file. So everything here is a pure function over the note's text:
//
// - `sourceRange` finds, in the Markdown, the words a person selected in the rendered note. The read
//   view carries no source positions (see `locate.ts`), so the words are matched with gaps that may
//   hold Markdown the reader never sees, and a repeated phrase is told apart by its ordinal. **It
//   answers `null` rather than guess**: a highlight put in the wrong place is worse than none.
// - `wrap` puts `==…==` round a range, one pair per line, merged with any highlight it touches, and
//   checks by rendering that the words read the same afterwards with one more mark — or answers
//   `null`.
// - `unwrap` takes the Nth highlight's marks away; `spans` lists the highlights, for `((` and the
//   server's twin (`highlight_spans` in `fm-app`, kept in step by `highlight.fixtures.json`).

import { Marked } from 'marked';
import { markHighlight } from './markHighlight';

/** A renderer of its own, knowing only `==`: enough to check that a highlight reads as it should. */
const marked = new Marked({ extensions: [markHighlight] });

export type Range = { from: number; to: number };
export type Span = { text: string; from: number; to: number; place?: string };

const WORD = /[\p{L}\p{N}]+/gu;

/** The words of a passage, in order (letters and digits; everything else is a gap). */
export function wordsOf(s: string): string[] {
  return s.match(WORD) ?? [];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The phrase as it reads on screen: its words, with any non-word run between them. */
export function renderedPattern(words: string[]): RegExp {
  return new RegExp(words.map(esc).join('[^\\p{L}\\p{N}]+'), 'gu');
}

/** The phrase as it may be written: its words, with gaps that may also hold a link's destination
 *  (`](https://…)`), a colour token (`{.blue}`) or an entity — what Markdown hides when it renders. */
export function sourcePattern(words: string[]): RegExp {
  const gap = '(?:\\]\\([^)\\n]*\\)|\\]\\{\\.[a-z]+\\}|&#?[a-zA-Z0-9]+;|[^\\p{L}\\p{N}])+';
  return new RegExp(words.map(esc).join(gap), 'gu');
}

/** Stretches of the text where Markdown means nothing: fenced code and inline code. */
export function codeRanges(src: string): Range[] {
  const out: Range[] = [];
  let offset = 0;
  let fence: { mark: string; from: number } | null = null;
  for (const line of src.split('\n')) {
    const m = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1][0] === fence.mark[0] && m[1].length >= fence.mark.length) {
        out.push({ from: fence.from, to: offset + line.length });
        fence = null;
      }
    } else if (m) {
      fence = { mark: m[1], from: offset };
    } else {
      // Inline code: a run of backticks closed by a run of the same length.
      const re = /(`+)([\s\S]*?[^`])\1(?!`)/g;
      for (let c = re.exec(line); c; c = re.exec(line)) {
        out.push({ from: offset + c.index, to: offset + c.index + c[0].length });
      }
    }
    offset += line.length + 1;
  }
  if (fence) out.push({ from: fence.from, to: src.length });
  return out;
}

const inside = (rs: Range[], at: number) => rs.some((r) => at >= r.from && at < r.to);

/** Link and image destinations, `](…)`: words in an address are not words on screen. */
function destinations(src: string): Range[] {
  const out: Range[] = [];
  const re = /\]\([^)\n]*\)/g;
  for (let m = re.exec(src); m; m = re.exec(src))
    out.push({ from: m.index, to: m.index + m[0].length });
  return out;
}

/**
 * Where in `draft` the selected words are: the `nth` (0-based) occurrence of the phrase, counted the
 * way the rendered text counts it, given that the rendered note holds it `shown` times in all.
 *
 * `null` when the words cannot be placed for sure: none found; inside code; or the source holds the
 * phrase a different number of times than the screen does (an embed, a chip's title, a word in an
 * address), so the ordinal could point at the wrong one.
 */
export function sourceRange(
  draft: string,
  selected: string,
  nth: number,
  shown: number,
): Range | null {
  const words = wordsOf(selected);
  if (!words.length) return null;
  const code = codeRanges(draft);
  const dest = destinations(draft);
  const hits: Range[] = [];
  const re = sourcePattern(words);
  for (let m = re.exec(draft); m; m = re.exec(draft)) {
    const r = { from: m.index, to: m.index + m[0].length };
    if (inside(dest, r.from) || inside(dest, r.to - 1)) continue;
    hits.push(r);
  }
  if (!hits.length) return null;
  if (hits.length !== shown) return null;
  const hit = hits[Math.min(nth, hits.length - 1)];
  if (inside(code, hit.from) || inside(code, hit.to - 1)) return null;
  // A selection that starts or ends inside a word takes the whole word, as readers expect.
  const wordy = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  let { from, to } = hit;
  while (from > 0 && wordy(draft[from - 1])) from--;
  while (to < draft.length && wordy(draft[to])) to++;
  return { from, to };
}

/** Count the phrase in rendered text (what the person sees), for `sourceRange`'s `nth` and `shown`. */
export function countShown(text: string, selected: string): number {
  const words = wordsOf(selected);
  if (!words.length) return 0;
  return text.match(renderedPattern(words))?.length ?? 0;
}

// Inline constructs a range must not cut in two: `==a **b== c**` would undo the bold and show the
// marks as text. When an end of the range falls inside one, it moves out to the construct's edge.
const CONSTRUCTS: RegExp[] = [
  /!?\[[^\]\n]*\]\([^)\n]*\)/g, // a link or an image
  /\[[^\]\n]+\]\{\.[a-z]+\}/g, // a colour token
  /(`+)[^`\n]*?\1/g, // inline code
  /\*\*[^*\n]+?\*\*/g,
  /__[^_\n]+?__/g,
  /\*[^*\n]+?\*/g,
  /(?<![\p{L}\p{N}])_[^_\n]+?_(?![\p{L}\p{N}])/gu,
  /~~[^~\n]+?~~/g,
  /==(?=\S)[^\n]*?\S==(?!=)/g, // an existing highlight: merged with
  /<https?:\/\/[^>\s]+>/g,
];

function constructs(src: string): Range[] {
  const out: Range[] = [];
  for (const re of CONSTRUCTS) {
    re.lastIndex = 0;
    for (let m = re.exec(src); m; m = re.exec(src)) {
      out.push({ from: m.index, to: m.index + m[0].length });
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return out;
}

/** Widen a range until neither end cuts a construct in two, and it covers any highlight it touches. */
export function snap(src: string, r: Range): Range {
  const cs = constructs(src);
  let { from, to } = r;
  for (let changed = true; changed;) {
    changed = false;
    for (const c of cs) {
      const isMark = src.startsWith('==', c.from);
      // A highlight that touches or overlaps the range is taken in whole (merged with).
      const touches = isMark ? c.from <= to && c.to >= from : false;
      if ((c.from < from && from < c.to) || (touches && c.from < from)) {
        from = c.from;
        changed = true;
      }
      if ((c.from < to && to < c.to) || (touches && c.to > to)) {
        to = c.to;
        changed = true;
      }
    }
  }
  return { from, to };
}

/** Text the renderer shows for some Markdown, and how many marks it draws. */
function shown(md: string): { text: string; marks: number } {
  const html = marked.parse(md, { async: false }) as string;
  return {
    text: html
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
    marks: (html.match(/<mark>/g) ?? []).length,
  };
}

/** A line's block prefix, which stays outside the marks: indent, `>`, a list marker, a task box, `#`. */
const PREFIX = /^(\s*(?:>\s?)*\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|#{1,6}\s+)?)/;

/**
 * `draft` with `==…==` round `[from, to)`, or `null` when that cannot be done cleanly (inside a code
 * block; or the result would not read the same with one more mark).
 *
 * One pair per line the range crosses: a mark cannot cross a block, and keeping each line's own
 * prefix (a list marker, `>`) outside its pair is what keeps the lists and quotes intact.
 */
export function wrap(draft: string, from: number, to: number): string | null {
  if (from >= to) return null;
  const code = codeRanges(draft).filter((c) =>
    /^\s*(`{3}|~{3})/.test(draft.slice(c.from, c.from + 8)),
  );
  if (inside(code, from) || inside(code, to - 1)) return null;
  const r = snap(draft, { from, to });
  // The highlights inside are merged into the new one: their own marks go.
  const inner = draft.slice(r.from, r.to).replace(/==(?=\S)([^\n]*?\S)==(?!=)/g, '$1');
  const lines = inner.split('\n');
  const out = lines.map((line, i) => {
    const pre = i === 0 && !atLineStart(draft, r.from) ? '' : (PREFIX.exec(line)?.[1] ?? '');
    const body = line.slice(pre.length);
    const lead = /^\s*/.exec(body)![0];
    const trail = /\s*$/.exec(body)![0];
    const words = body.slice(lead.length, body.length - trail.length);
    return words ? `${pre}${lead}==${words}==${trail}` : line;
  });
  const next = draft.slice(0, r.from) + out.join('\n') + draft.slice(r.to);
  const a = shown(draft);
  const b = shown(next);
  if (a.text !== b.text || b.marks <= marksIn(a, draft, r)) return null;
  return next;
}

const atLineStart = (src: string, at: number) => at === 0 || src[at - 1] === '\n';

/** The marks the old text had, less those merged into the new range — so a merge still counts. */
function marksIn(a: { marks: number }, src: string, r: Range): number {
  const merged = (src.slice(r.from, r.to).match(/==(?=\S)[^\n]*?\S==(?!=)/g) ?? []).length;
  return a.marks - merged;
}

/** Every highlight in document order, outside code. `place` is the asset link on the same line, if
 *  any (a PDF's highlights are list lines ending in a link to the page). */
export function spans(draft: string): Span[] {
  const code = codeRanges(draft);
  const out: Span[] = [];
  const re = /==(?=\S)((?:(?!\n\s*\n)[\s\S])*?\S)==(?!=)/g;
  for (let m = re.exec(draft); m; m = re.exec(draft)) {
    if (inside(code, m.index)) {
      re.lastIndex = m.index + 2;
      continue;
    }
    const from = m.index;
    const to = from + m[0].length;
    const lineEnd = draft.indexOf('\n', to);
    const rest = draft.slice(to, lineEnd === -1 ? draft.length : lineEnd);
    const place = /\]\((asset:[^)\s]+)\)/.exec(rest)?.[1];
    out.push({ text: plain(m[1]), from, to, ...(place ? { place } : {}) });
  }
  return out;
}

/** `draft` with the `nth` highlight's marks taken away, or `null` if there is no such highlight. */
export function unwrap(draft: string, nth: number): string | null {
  const s = spans(draft)[nth];
  if (!s) return null;
  return draft.slice(0, s.from) + draft.slice(s.from + 2, s.to - 2) + draft.slice(s.to);
}

/**
 * The text a read view shows, as `sourceRange` must count it: every text node under `root` except
 * those inside an embedded note (another file's text, not this one's), up to `end` when given.
 */
export function shownText(root: Node, end?: { node: Node; offset: number }): string {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let out = '';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const inEmbed = !!(n.parentElement && n.parentElement.closest('.note-embed'));
    if (end) {
      // A text node at or after the end point stops the walk (at it: only its part before).
      if (n === end.node) {
        if (!inEmbed) out += (n.textContent ?? '').slice(0, end.offset);
        break;
      }
      const pos = end.node.compareDocumentPosition(n);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING && !(pos & Node.DOCUMENT_POSITION_CONTAINED_BY))
        break;
      if (pos & Node.DOCUMENT_POSITION_CONTAINED_BY) {
        // `end` is an element and this node is inside it: count only children before `offset`.
        const child = [...end.node.childNodes].findIndex((c) => c === n || c.contains(n));
        if (child >= end.offset) break;
      }
    }
    if (!inEmbed) out += n.textContent ?? '';
  }
  return out;
}

/** A highlight's words as they read: links to their text, emphasis and code marks gone. */
export function plain(md: string): string {
  return md
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\{\.[a-z]+\}/g, '$1')
    .replace(/(\*\*|__|~~|\*|`+)(?=\S)([^\n]*?\S)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}])_(?=\S)([^\n]*?\S)_(?![\p{L}\p{N}])/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
