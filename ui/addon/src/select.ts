// **The page side of "Bring in"** (`data-sources-research-2026-11-15.md` §11). On every web page, top
// frame only, idle until the person acts:
//
// - **After a selection**, what the person chose in Settings → Browser: `offer` (the starting choice) shows
//   **formicaria's icon, floating right where the pointer let go** (owner, 2026-11-16: *"it should be
//   closer to the selection … not a text but a floating formicaria icon"*), its tooltip naming the
//   note it goes into; `bring` brings every selection in at once (Alt held skips; a double-click on a
//   word never brings); `nothing`.
// - **Snip** (`snip.ts`): Ctrl+Shift+drag, or the ant in the address bar, or Alt+Shift+S.
//
// What happened is said in a bubble on the spot, with Undo. It reads only what the person selected or
// drew, never acts on what the page says, and draws in closed shadow roots the page cannot see into.
import { bubble, progress, snipping, startSnip } from './snip';
import { offersFor as hows, type How } from '../../src/lib/web/offers';

declare const browser: {
  storage: {
    local: { get(k: string[]): Promise<Record<string, unknown>> };
    onChanged: {
      addListener(f: (c: Record<string, { newValue?: unknown }>, area: string) => void): void;
    };
  };
  runtime: {
    sendMessage<T>(m: unknown): Promise<T>;
    onMessage: { addListener(f: (m: { type?: string }) => void): void };
  };
};

type After = 'offer' | 'bring' | 'nothing';
let after: After = 'offer';
let front = '';

void browser.storage.local.get(['after', 'front']).then((s) => {
  if (s.after === 'bring' || s.after === 'nothing') after = s.after;
  front = typeof s.front === 'string' ? s.front : '';
});
browser.storage.onChanged.addListener((c, area) => {
  if (area !== 'local') return;
  if (c.after) after = (c.after.newValue as After) ?? 'offer';
  if (c.front) front = (c.front.newValue as string) ?? '';
});
browser.runtime.onMessage.addListener((msg) => {
  const m = msg as { type?: string; done?: number; total?: number } | undefined;
  if (m?.type === 'snip') startSnip();
  if (m?.type === 'progress') progress(Number(m.done) || 0, Number(m.total) || 0);
});

// formicaria's mark: the ant on its red square (`browser/kit/branding/about-logo.svg`).
const LOGO = `<svg viewBox="0 0 512 512" aria-hidden="true"><rect width="512" height="512" rx="112" fill="#dc2626"/><g fill="none" stroke="#1a1205" stroke-width="22" stroke-linecap="round"><path d="M240 122 C 212 88, 198 76, 178 66"/><path d="M272 122 C 300 88, 314 76, 334 66"/><path d="M232 214 C 188 196, 150 196, 118 214"/><path d="M228 240 C 180 240, 140 252, 110 278"/><path d="M232 266 C 190 286, 156 308, 138 338"/><path d="M280 214 C 324 196, 362 196, 394 214"/><path d="M284 240 C 332 240, 372 252, 402 278"/><path d="M280 266 C 322 286, 356 308, 374 338"/></g><g fill="#1a1205"><circle cx="256" cy="150" r="40"/><circle cx="256" cy="232" r="32"/><ellipse cx="256" cy="346" rx="54" ry="66"/></g></svg>`;

let host: HTMLElement | null = null;
let root: ShadowRoot | null = null;
let face: HTMLElement | null = null;

function hide() {
  host?.remove();
}

/** The selection as the background needs it: its HTML and its words. */
function selected(): { html: string; text: string; before: string } | null {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const text = sel.toString().trim();
  const div = document.createElement('div');
  for (let i = 0; i < sel.rangeCount; i++) div.append(sel.getRangeAt(i).cloneContents());
  if (!text && !div.querySelector('img, video, audio')) return null;
  // The words just before it on the page: what tells repeated words apart in the page's copy.
  let before = '';
  try {
    const r = document.createRange();
    r.setStart(document.body, 0);
    const first = sel.getRangeAt(0);
    r.setEnd(first.startContainer, first.startOffset);
    before = r.toString().slice(-300);
  } catch {
    /* no words before */
  }
  return { html: div.innerHTML, text, before };
}

function inEditable(): boolean {
  const n = getSelection()?.anchorNode;
  const e = n instanceof Element ? n : n?.parentElement;
  return !!e?.closest('input, textarea, [contenteditable=""], [contenteditable="true"]');
}

interface Result {
  ok: boolean;
  say?: string;
  undoHighlight?: { note: string; text: string };
  undoLine?: { note: string; line: string };
  title?: string;
  error?: string;
  note?: string;
  inserted?: string;
  alt?: { label: string; token: string };
}

type Aim = { note?: string; noteTitle?: string; where?: string; fresh?: boolean; how?: How };
/** A note the chooser offers (`background.ts`'s `IntoHit`): its name, and its section. */
type Hit = { id: string; title: string; where: string };

async function bring(
  s: { html: string; text: string },
  at: { x: number; y: number },
  aim: Aim = {},
) {
  const r = await browser.runtime
    .sendMessage<Result>({ type: 'bring-selection', html: s.html, text: s.text, ...aim })
    .catch((e) => ({ ok: false, error: String(e) }) as Result);
  bubble(at, r ?? { ok: false, error: 'no answer' });
}

/** formicaria's icon, floating where the pointer let go of the selection. **A click opens the
 *  chooser** (owner, 2026-11-16: *"if one clicks on it … the user can search for the note where they
 *  want it to go, otherwise it is not clear"*): the note in front first (Enter), a field to find any
 *  other note, and a new note. */
function chip(at: { x: number; y: number }, s: { html: string; text: string; before?: string }) {
  if (!host) {
    host = document.createElement('formicaria-chip');
    root = host.attachShadow({ mode: 'closed' });
  }
  const r = root!;
  r.innerHTML = `<style>
      :host { all: initial; position: fixed; z-index: 2147483647; font: 14px/1.35 system-ui, sans-serif; }
      .ant { all: initial; display: block; width: 28px; height: 28px; cursor: pointer; border-radius: 8px;
        box-shadow: 0 2px 8px rgba(0,0,0,.3); transition: transform .12s; }
      .ant:hover { transform: scale(1.15); }
      svg { display: block; width: 28px; height: 28px; }
      .menu { display: none; width: 280px; background: #fff; color: #1a1205; border-radius: 10px;
        box-shadow: 0 6px 24px rgba(0,0,0,.28); padding: 6px; }
      .menu.open { display: block; }
      .row { all: initial; display: block; box-sizing: border-box; width: 100%; padding: 7px 9px; border-radius: 6px;
        cursor: pointer; font: inherit; color: inherit; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .row:hover, .row:focus { background: #fde2e2; outline: none; }
      .main { font-weight: 600; }
      input { all: initial; display: block; box-sizing: border-box; width: 100%; margin: 4px 0; padding: 7px 9px;
        border: 1px solid #d6cfc7; border-radius: 6px; font: inherit; color: inherit; background: #fff; }
      .found:empty { display: none; }
      .muted { color: #6b6158; }
      .hit { display: flex; align-items: baseline; gap: 6px; }
      .hit .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .where { flex: none; color: #6b6158; font-size: 12px; }
      .head { all: initial; display: block; padding: 6px 9px 2px; font: 12px/1.3 system-ui, sans-serif; color: #6b6158; }
    </style><button type="button" class="ant">${LOGO}</button><div class="menu" role="menu"></div>`;
  face = r.querySelector('.ant');
  const menu = r.querySelector('.menu') as HTMLElement;
  // Pressing the icon must not clear the selection it is about to bring.
  face?.addEventListener('mousedown', (e) => e.preventDefault());
  const tip = front ? `Bring into “${front}”, or choose a note` : 'Bring into a note';
  face?.setAttribute('title', tip);
  face?.setAttribute('aria-label', tip);
  const offers = hows(s);
  let how: How | undefined = offers[0]?.how;
  const into = (aim: Aim) => {
    hide();
    void bring(s, { x: at.x, y: at.y + 4 }, { ...aim, how });
  };
  const row = (label: string, act: () => void, cls = 'row') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      act();
    });
    return b;
  };
  const open = () => {
    menu.replaceChildren();
    // How, first (when there is a choice): one line each, the chosen one marked; then where.
    if (offers.length) {
      const choice = document.createElement('div');
      choice.setAttribute('role', 'radiogroup');
      choice.setAttribute('aria-label', 'how to bring it in');
      const draw = () =>
        choice.replaceChildren(
          ...offers.map((o) => {
            const b = row(`${o.how === how ? '● ' : '○ '}${o.label}`, () => {
              how = o.how;
              draw();
            });
            b.setAttribute('role', 'radio');
            b.setAttribute('aria-checked', String(o.how === how));
            b.dataset.how = o.how;
            return b;
          }),
        );
      draw();
      menu.append(choice);
    }
    const main = row(
      front ? `Into “${front}”` : 'Into a new note',
      () => into(front ? {} : { fresh: true }),
      'row main',
    );
    const field = document.createElement('input');
    field.type = 'search';
    field.placeholder = 'Another note…';
    field.setAttribute('aria-label', 'find the note to bring it into');
    const found = document.createElement('div');
    found.className = 'found';
    let hits: Hit[] = [];
    let seq = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Each note by the name the app gives it, with its section beside it, so two alike can be told
    // apart (2026-12-07: an untitled reading list came first and read "Untitled").
    const hitRow = (h: Hit) => {
      const b = row('', () => into({ note: h.id, noteTitle: h.title, where: h.where }), 'row hit');
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = h.title;
      b.append(name);
      if (h.where) {
        const w = document.createElement('span');
        w.className = 'where';
        w.textContent = h.where;
        b.append(w);
      }
      b.title = h.where ? `${h.title} · ${h.where}` : h.title;
      return b;
    };
    const head = (text: string) =>
      Object.assign(document.createElement('div'), { className: 'head', textContent: text });
    // **Before a word is typed, the notes brought into lately** — the reading list one adds to every
    // day is one press away, not a search.
    const showLately = async () => {
      const mine = ++seq;
      const got = await browser.runtime
        .sendMessage<Hit[]>({ type: 'notes-lately' })
        .catch(() => [] as Hit[]);
      if (mine !== seq || field.value.trim()) return;
      hits = (got ?? []).filter((h) => h.title !== front);
      found.replaceChildren(
        ...(hits.length ? [head('Brought into lately'), ...hits.map(hitRow)] : []),
      );
    };
    field.addEventListener('input', () => {
      clearTimeout(timer);
      const q = field.value.trim();
      if (!q) return void showLately();
      timer = setTimeout(async () => {
        const mine = ++seq;
        const got = await browser.runtime
          .sendMessage<Hit[]>({ type: 'search-notes', q })
          .catch(() => [] as Hit[]);
        if (mine !== seq) return;
        hits = got ?? [];
        found.replaceChildren(
          ...(hits.length
            ? hits.map(hitRow)
            : [
                Object.assign(document.createElement('div'), {
                  className: 'row muted',
                  textContent: 'No note found',
                }),
              ]),
        );
      }, 180);
    });
    field.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && hits[0])
        into({ note: hits[0].id, noteTitle: hits[0].title, where: hits[0].where });
      if (e.key === 'Escape') hide();
    });
    void showLately();
    // **Highlight** (`decisions.md` 2026-11-29): the words marked in the page's kept note.
    const mark = s.text
      ? row('Highlight', () => {
          hide();
          void browser.runtime
            .sendMessage<Result>({
              type: 'highlight-selection',
              text: s.text,
              before: s.before ?? '',
            })
            .catch((e) => ({ ok: false, error: String(e) }) as Result)
            .then((r) => bubble({ x: at.x, y: at.y + 4 }, r ?? { ok: false, error: 'no answer' }));
        })
      : null;
    if (mark) menu.append(mark);
    menu.append(main, field, found);
    if (front) menu.append(row('Into a new note', () => into({ fresh: true })));
    menu.classList.add('open');
    face!.style.display = 'none';
    (main as HTMLElement).focus();
  };
  // On the host, so a click on the icon (and only before the chooser is open) opens it.
  host.onclick = (e) => {
    if (menu.classList.contains('open')) return;
    e.preventDefault();
    e.stopPropagation();
    open();
  };
  host.style.left = `${Math.max(4, Math.min(at.x, innerWidth - 290))}px`;
  host.style.top = `${Math.max(4, Math.min(at.y, innerHeight - 260))}px`;
  document.documentElement.append(host);
}

function flash(rect: DOMRect) {
  const f = document.createElement('formicaria-flash');
  f.style.cssText = `all:initial;position:fixed;z-index:2147483647;pointer-events:none;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;background:rgba(220,38,38,.18);border-radius:3px;transition:opacity .6s`;
  document.documentElement.append(f);
  setTimeout(() => (f.style.opacity = '0'), 250);
  setTimeout(() => f.remove(), 900);
}

function settled(e: MouseEvent | KeyboardEvent) {
  if (snipping() || after === 'nothing' || inEditable()) return hide();
  const s = selected();
  if (!s) return hide();
  const sel = getSelection()!;
  const range = sel.getRangeAt(sel.rangeCount - 1);
  // Right beside where it ended: the pointer, or (from the keyboard) the end of the last line.
  const lines = range.getClientRects();
  const last = lines[lines.length - 1] ?? range.getBoundingClientRect();
  const at =
    e instanceof MouseEvent
      ? { x: e.clientX + 10, y: e.clientY + 12 }
      : { x: last.right + 6, y: last.bottom + 4 };
  if (after === 'bring') {
    if (e.altKey || (e instanceof MouseEvent && e.detail === 2)) return;
    flash(range.getBoundingClientRect());
    void bring(s, at);
    return;
  }
  chip(at, s);
}

addEventListener(
  'mousedown',
  (e) => {
    if (host && !e.composedPath().includes(host)) hide();
    // **Ctrl+Shift+drag snips** an area, from where the press began.
    if (e.button === 0 && e.ctrlKey && e.shiftKey && !snipping()) {
      e.preventDefault();
      e.stopPropagation();
      startSnip({ x: e.clientX, y: e.clientY });
    }
  },
  true,
);
addEventListener('mouseup', (e) => {
  if (host && e.composedPath().includes(host)) return;
  setTimeout(() => settled(e), 0);
});
addEventListener('keyup', (e) => {
  if (host && document.activeElement === host) return;
  if (e.shiftKey || e.key === 'Shift') setTimeout(() => settled(e), 0);
});
addEventListener('scroll', hide, { passive: true });
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hide();
  else if (host && document.activeElement === host) return;
});

export {};
