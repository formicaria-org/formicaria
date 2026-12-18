// **Is this page the panel beside the web's tabs?** (`formicaria.cfg`, `toggleBeside`; `decisions.md`
// 2026-12-18.) The browser opens the panel's first page with `?side`; the mark is kept for the page's
// own session, so it holds as the panel moves from its box to a note and on. In the panel one thing is
// shown at a time, and the note it holds is where *Bring in* goes while it is on screen.
const KEY = 'fm-side';

export function inSide(): boolean {
  try {
    if (new URLSearchParams(location.search).has('side')) sessionStorage.setItem(KEY, '1');
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}
