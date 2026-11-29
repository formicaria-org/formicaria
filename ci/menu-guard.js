// **The menu guard** (2026-11-29; the owner: *"if I press something on the web (three dots) I expect
// something opens close and aligned to it, same for the other options, like always on apps"*, and
// *"we need to have this test whenever we add a button"*). Run in a page by usability-check.py and
// phone-media-check.py on the screens they walk, after the layout guard. It presses, one by one,
// every visible button that says it opens something (`aria-haspopup`), and answers a list of
// problems, empty when every one is right:
// - pressing it shows nothing new;
// - what it shows is not beside it (more than GAP pixels from the button's box);
// - what it shows is beside it but lined up with none of its edges;
// - what it shows does not go away again (pressed again, then a press outside it).
// A button whose job is to open something that is meant to take the screen, not to sit beside it,
// says so with `data-opens="screen"` and is left out; keep that list short.
// Each button is put back as it was: pressed again to close (as a person toggles a menu), and only if
// that leaves it open, a press outside it.
return (async () => {
  const GAP = 24;
  const ALIGN = 24;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const frames = () =>
    new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  const shown = (el) => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    }
    return true;
  };
  const name = (el) =>
    (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || el.tagName)
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 40);
  const POP = '[role=menu], [role=listbox], [role=dialog], [role=toolbar], [popover]';
  const popups = () => [...document.querySelectorAll(POP)].filter(shown);
  const buttons = [...document.querySelectorAll('[aria-haspopup]')].filter(
    (b) =>
      shown(b) &&
      !b.disabled &&
      b.getAttribute('aria-haspopup') !== 'false' &&
      b.dataset.opens !== 'screen' &&
      !b.closest(POP),
  );
  const problems = [];
  for (const b of buttons) {
    if (!shown(b)) continue;
    // As a person would: scrolled to first, when it is off the screen in something that scrolls.
    b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    await frames();
    const before = new Set(popups());
    const br = b.getBoundingClientRect();
    // Said before pressing: if the press leaves the page, the walk reads it from the next one.
    try {
      sessionStorage.setItem('fm-menu-guard', name(b));
    } catch {
      /* nothing kept: the walk says only that the page went */
    }
    b.click();
    await frames();
    await wait(200);
    const fresh = popups().filter((e) => !before.has(e) && !e.contains(b));
    // The outermost new thing: a menu, not one of its rows.
    const pop = fresh.find((e) => !fresh.some((o) => o !== e && o.contains(e)));
    if (!pop) {
      problems.push(`“${name(b)}”: pressing it shows nothing new`);
    } else {
      const r = pop.getBoundingClientRect();
      const dx = Math.max(0, r.left - br.right, br.left - r.right);
      const dy = Math.max(0, r.top - br.bottom, br.top - r.bottom);
      const away = Math.round(Math.hypot(dx, dy));
      const lined =
        Math.abs(r.left - br.left) <= ALIGN ||
        Math.abs(r.right - br.right) <= ALIGN ||
        Math.abs(r.top - br.top) <= ALIGN ||
        Math.abs(r.bottom - br.bottom) <= ALIGN ||
        (r.left <= br.left && r.right >= br.right);
      const box = (q) => `${Math.round(q.left)},${Math.round(q.top)} ${Math.round(q.width)}×${Math.round(q.height)}`;
      if (away > GAP)
        problems.push(`“${name(b)}”: “${name(pop)}” opens ${away}px away from it (button ${box(br)}, it ${box(r)})`);
      else if (!lined) problems.push(`“${name(b)}”: “${name(pop)}” is beside it but lined up with none of its edges`);
    }
    // Put it back as it was.
    if (pop && shown(pop) && shown(b)) {
      b.click();
      await frames();
      await wait(150);
    }
    // Still open: a press outside it, as a person dismisses a menu (`clickOutside`). Never Escape:
    // on a note's page Escape also closes the note, and the walk would be somewhere else.
    if (pop && shown(pop)) {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
      await frames();
      await wait(150);
    }
    if (pop && shown(pop)) problems.push(`“${name(b)}”: what it opens does not close again`);
    // A person's pace: a menu's entry in the history (Back closes it) is taken back by the browser a
    // moment after it closes, and the next press waits for that, as a hand would.
    await wait(600);
  }
  try {
    sessionStorage.removeItem('fm-menu-guard');
  } catch {
    /* nothing to forget */
  }
  return problems;
})();
