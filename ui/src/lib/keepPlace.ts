// **A page comes back where it was left** (`decisions.md` 2026-12-18, *every switch keeps the place*).
// A tab can be unloaded while another is in front (the browser does it when memory is short), loaded
// again, or stepped back to; a browser then returns only the document's own scroll, and formicaria's
// pages scroll boxes inside it. So each page of the shell, and the note beside it, keeps where its
// boxes are, in the tab's session, and puts them back as the content arrives. The person's own touch
// ends that at once.
//
// A note left *while being written* is not kept by pixels (the editor and the reading view have
// different heights): `NotePanel` keeps the line in the middle instead (`keepLine`).

type Box = { top: number; left: number; height: number };
type Place = Record<string, Box>;
const KEY = 'fm-places';
/** Places kept per tab: the last pages visited. */
const KEPT = 40;
/** How long content may take to arrive, and how long it must then hold still. */
const WAIT_MS = 8000;
const STILL_MS = 1000;

function read<T>(key: string, none: T): T {
  try {
    return (JSON.parse(sessionStorage.getItem(key) ?? 'null') as T | null) ?? none;
  } catch {
    return none;
  }
}
function write(key: string, v: unknown) {
  try {
    if (v === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* nothing kept: the page opens at its start */
  }
}

/** A box by its first class and which of them it is: the same box when the page is drawn again. */
function nameOf(root: Element, el: Element): string | null {
  const c = el.classList[0];
  if (!c) return null;
  return `${c} ${[...root.getElementsByClassName(c)].indexOf(el)}`;
}
function boxOf(root: Element, name: string): Element | undefined {
  const at = name.lastIndexOf(' ');
  return root.getElementsByClassName(name.slice(0, at))[Number(name.slice(at + 1))];
}

/** `key`: what the element shows. `back`: put it where it was (else it opens at its start). */
export function keepPlace(node: HTMLElement, { key, back }: { key: string; back: boolean }) {
  const place: Place = back ? (read<Record<string, Place>>(KEY, {})[key] ?? {}) : {};
  let save: ReturnType<typeof setTimeout> | undefined;
  let restoring: ReturnType<typeof setInterval> | undefined;

  function keep() {
    clearTimeout(save);
    save = undefined;
    const all = read<Record<string, Place>>(KEY, {});
    delete all[key]; // last in, so the oldest are the ones let go
    if (Object.keys(place).length) all[key] = place;
    write(KEY, Object.fromEntries(Object.entries(all).slice(-KEPT)));
  }
  function note(el: Element) {
    const name = nameOf(node, el);
    // Not laid out (its tab or its page going away): what it reads is not where it was.
    if (!name || !el.clientHeight || el.closest('.cm-editor')) return;
    if (el.querySelector('.cm-editor') || (!el.scrollTop && !el.scrollLeft)) delete place[name];
    else place[name] = { top: el.scrollTop, left: el.scrollLeft, height: el.scrollHeight };
    save ??= setTimeout(keep, 200);
  }
  const onScroll = (e: Event) => {
    if (restoring === undefined && e.target instanceof Element) note(e.target);
  };
  const onHidden = () => save !== undefined && keep();

  function stop() {
    if (restoring === undefined) return;
    clearInterval(restoring);
    restoring = undefined;
    for (const ev of TOUCHES) node.removeEventListener(ev, stop, true);
  }
  // Words a followed link asked for (`place.ts`) win over where the note was.
  if (Object.keys(place).length && !read('fm-arrival', null)) {
    const began = Date.now();
    const heights = new Map<string, number>();
    let moved = began;
    const put = () => {
      for (const [name, at] of Object.entries(place)) {
        const el = boxOf(node, name);
        if (!el?.clientHeight || heights.get(name) === el.scrollHeight) continue;
        // Being written in already (a click before it settled): the editor has the place.
        if (el.querySelector('.cm-editor')) return stop();
        heights.set(name, el.scrollHeight);
        el.scrollTop = at.top;
        el.scrollLeft = at.left;
        moved = Date.now();
      }
      const there = Object.entries(place).every(([n, at]) => (heights.get(n) ?? 0) >= at.height);
      const now = Date.now();
      if ((there && now - moved > STILL_MS) || now - began > WAIT_MS) stop();
    };
    for (const ev of TOUCHES) node.addEventListener(ev, stop, true);
    restoring = setInterval(put, 40);
  }
  node.addEventListener('scroll', onScroll, { capture: true, passive: true });
  document.addEventListener('visibilitychange', onHidden);
  addEventListener('pagehide', onHidden);
  return {
    destroy() {
      stop();
      onHidden();
      node.removeEventListener('scroll', onScroll, { capture: true });
      document.removeEventListener('visibilitychange', onHidden);
      removeEventListener('pagehide', onHidden);
    },
  };
}
const TOUCHES = ['wheel', 'pointerdown', 'touchstart', 'keydown'];

/** **The line a note was left at while being written**, as words to find again; `null` forgets it. */
export const keepLine = (id: string, line: unknown) =>
  write('fm-line', line === null ? null : { id, line });
export function keptLine<T>(id: string): T | null {
  const v = read<{ id: string; line: T } | null>('fm-line', null);
  return v?.id === id ? v.line : null;
}

/** **The note open beside a page**, kept so that it is there again when its tab is loaded again. */
export const keepItem = (path: string, id: string | null) =>
  write('fm-item', id ? { path, id } : null);
export function keptItem(path: string): string | null {
  const v = read<{ path: string; id: string } | null>('fm-item', null);
  return v?.path === path ? v.id : null;
}
