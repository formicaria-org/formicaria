// **A window comes back where it was left** (the owner, 2026-12-15: going from a web page back to
// an open note showed the note from its top). Every window stays mounted, but the ones not in front
// are `display: none` (`App.svelte`, `--cell`), and a browser forgets the scroll position of anything
// inside an element it stops laying out. So the place is kept here, for every window and every
// scrolling box in it (a note, a feed, a board's columns), not in each view.
//
// Positions are recorded as they change, while the window is on the screen — a hidden window reads
// 0 for all of them, which is the very loss this repairs. When the window is in front again, a box
// that came back at its start is returned to where it was; one that kept its place (a tiled layout,
// where nothing is hidden, or a browser that remembers) is left alone.

type Place = { top: number; left: number };

export function keepScroll(node: HTMLElement, inFront: boolean) {
  const places = new Map<Element, Place>();
  const onScreen = () => node.getClientRects().length > 0;

  function onScroll(e: Event) {
    const el = e.target;
    if (!(el instanceof Element) || !onScreen()) return;
    places.set(el, { top: el.scrollTop, left: el.scrollLeft });
  }
  node.addEventListener('scroll', onScroll, { capture: true, passive: true });

  function restore() {
    for (const [el, at] of places) {
      if (!el.isConnected || !node.contains(el)) {
        places.delete(el);
        continue;
      }
      if (at.top && el.scrollTop === 0) el.scrollTop = at.top;
      if (at.left && el.scrollLeft === 0) el.scrollLeft = at.left;
    }
  }

  return {
    update(next: boolean) {
      const back = next && !inFront;
      inFront = next;
      if (!back) return;
      restore();
      // Once more after the frame: a view that draws on being shown has its height by then.
      requestAnimationFrame(restore);
    },
    destroy() {
      node.removeEventListener('scroll', onScroll, { capture: true });
    },
  };
}
