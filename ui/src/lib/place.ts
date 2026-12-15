// **A place in a note, found by its words** (`decisions.md` 2026-11-29, *a quote is a copy with a link
// to its place*). A quote's source line links to `note:<id>#:~:text=<words>` — the same Text Fragment
// form a web page's quote uses (`clip.ts: textFragment`): the passage's words, or its first five and
// last five. No block id is needed (*the atom is the file*); if the words are gone, the note still
// opens, and says so.
//
// Following such a link opens the note through the usual `onnavigate(id)`, with the words waiting
// here (`expectArrival`); the pane that shows that note takes them (`takeArrival`) once it has drawn,
// finds them (`findQuote`) and shows them (`showArrival`): in the middle of the view, marked a moment.

export interface Quote {
  start: string;
  end?: string;
}

/** `note:<id>` and the words its fragment names, if any. `null` for anything but a note link. */
export function parsePlace(href: string): { id: string; quote: Quote | null } | null {
  const m = /^note:([0-9A-Za-z]{26})(?:#(.*))?$/.exec(href.trim());
  if (!m) return null;
  return { id: m[1], quote: m[2] ? fragmentQuote(m[2]) : null };
}

/** The words of a Text Fragment (`:~:text=[prefix-,]start[,end][,-suffix]`), or `null`. */
export function fragmentQuote(frag: string): Quote | null {
  const spec = /(?:^|&|:~:)text=([^&]*)/.exec(frag)?.[1];
  if (!spec) return null;
  const parts = spec.split(',').map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  });
  if (parts.length && parts[0].endsWith('-')) parts.shift(); // a prefix
  if (parts.length && parts[parts.length - 1].startsWith('-')) parts.pop(); // a suffix
  if (!parts.length || !parts[0].trim()) return null;
  return parts.length > 1 ? { start: parts[0], end: parts[1] } : { start: parts[0] };
}

const tokenPattern = (s: string) =>
  s
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');

/** The words in a rendered view, as a DOM range: outside embedded notes, whitespace-insensitive and
 *  case-insensitive (as browsers match Text Fragments). `null` when they are not there. */
export function findQuote(root: Node, q: Quote): globalThis.Range | null {
  const nodes: { node: Text; from: number }[] = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    if (n.parentElement?.closest('.note-embed')) continue;
    nodes.push({ node: n, from: text.length });
    text += n.data;
  }
  const start = new RegExp(tokenPattern(q.start), 'iu').exec(text);
  if (!start) return null;
  let to = start.index + start[0].length;
  if (q.end) {
    const re = new RegExp(tokenPattern(q.end), 'giu');
    re.lastIndex = to;
    const end = re.exec(text);
    if (!end) return null;
    to = end.index + end[0].length;
  }
  const at = (i: number, isEnd: boolean) => {
    for (let k = nodes.length - 1; k >= 0; k--) {
      const n = nodes[k];
      if (isEnd ? n.from < i : n.from <= i) return { node: n.node, offset: i - n.from };
    }
    return null;
  };
  const a = at(start.index, false);
  const b = at(to, true);
  if (!a || !b) return null;
  const r = document.createRange();
  r.setStart(a.node, a.offset);
  r.setEnd(b.node, b.offset);
  return r;
}

// The words a followed link is waiting to show, by note: in the session, so that a pane drawn after
// a page change (formicaria's browser opens a note as a page) still finds them.
const KEY = 'fm-arrival';
export const ARRIVAL_EVENT = 'fm-arrival';

export function expectArrival(id: string, q: Quote) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ id, q, at: Date.now() }));
  } catch {
    /* nothing kept: the note still opens */
  }
  // A pane already showing that note takes it now, without being drawn again.
  setTimeout(() => dispatchEvent(new CustomEvent(ARRIVAL_EVENT, { detail: id })), 0);
}

/** The words waiting for this note, taken (only once, and only within a minute). */
export function takeArrival(id: string): Quote | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as {
      id: string;
      q: Quote;
      at: number;
    } | null;
    if (!v || v.id !== id || Date.now() - v.at > 60_000) return null;
    sessionStorage.removeItem(KEY);
    return v.q;
  } catch {
    return null;
  }
}

/** Bring the words to the middle of the view and mark them for a moment (CSS Custom Highlights,
 *  which change no element; where an engine lacks them, the words are only scrolled to). */
export function showArrival(r: globalThis.Range) {
  const el = r.startContainer.parentElement;
  el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  const css = globalThis.CSS as unknown as {
    highlights?: Map<string, unknown>;
  };
  const H = (globalThis as unknown as { Highlight?: new (...r: globalThis.Range[]) => unknown })
    .Highlight;
  if (!css?.highlights || !H) return;
  css.highlights.set('fm-arrive', new H(r));
  setTimeout(() => css.highlights?.delete('fm-arrive'), 2400);
}

/** **The words a line of the note's text shows when drawn** — its Markdown taken off (a heading's
 *  `#`, a list's marker and box, a quote's `>`, emphasis, a link's address, an image), as a quote
 *  `findQuote` can find in the reading view: its first eight words. `null` for a line with too
 *  little in it to be found again (blank, a rule, a lone short word). Used to keep the reader's
 *  place when the editor closes (2026-12-15). */
export function lineQuote(line: string): Quote | null {
  const plain = line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)?/, '')
    .replace(/\*\*|__|~~|==|[*`]/g, '');
  const words = plain.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (words.length < 2 && (words[0]?.length ?? 0) < 6) return null;
  return { start: words.slice(0, 8).join(' ') };
}
