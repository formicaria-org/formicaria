// **Nothing a part can do is dropped in silence** (2026-12-18; the owner, on the note beside a view no
// longer being resizable: *"symptom of the same lack of proper tests"*). `Pane` says what it can ask of
// the frame around it (`on…`). The older frame answered all of it; the computer's pages left some of it
// out, or handed over an empty function, and a control died or vanished without a word: search and undo
// (2026-11-17), a conflict's buttons (2026-11-22), sizing, a recipe's way into Food. So each one is
// answered on each page, or its absence is written here with the reason a person loses nothing.
import { expect, it } from 'vitest';
import pane from '../lib/Pane.svelte?raw';
import feature from './Feature.svelte?raw';
import shell from './Shell.svelte?raw';

const WHY: Record<string, Record<string, string>> = {
  'Feature.svelte': {
    onreorder: 'one pane fills the page: there is no other to change places with',
    onresize: 'one pane fills the page: the tab or window is what is sized',
    onfocus: 'one pane fills the page: it is always the one in front',
    ondiscarded: 'the lists follow the server’s own word of every change (`listenChanges`)',
    ongo: 'Home’s links only, and Home is drawn by the page itself, with its own `go`',
    onahead: 'swiping between a group’s views is not on the computer (`known-issues.md`)',
  },
  'Shell.svelte': {
    onresolve: 'a note only: conflicts are listed on their own page',
    onmove: 'a note only: no board to move a card on',
    onstatus: 'a note only: its own status field writes by itself',
    onsaved: 'the lists and the backup loop follow the server’s word of every change',
    ondiscarded: 'the lists follow the server’s own word of every change',
    ontitle: 'the note beside names no tab: the page beside it does',
    onreorder: 'one note beside: nothing to change places with',
    onresize: 'sized by the edge of its own box (`.item-edge`), not by columns',
    onfocus: 'nothing depends on which of the two is in front',
    onahead: 'a note only: no views to swipe between',
    ongo: 'a note only: links and recipes go through `onnavigate` and `onopenrecipe`',
  },
};

/** What `Pane` may ask, read from its own list of props. */
const asks = [...pane.slice(pane.indexOf('interface Props')).matchAll(/^ {4}(on[a-z]+)\??:/gm)].map(
  (m) => m[1],
);

/** What one page answers: each `on…` given to its `<Pane>`, and whether it does anything. */
function answers(source: string): Map<string, boolean> {
  const from = source.indexOf('<Pane\n');
  const tag = source.slice(from, source.indexOf('headed={false}', from));
  const out = new Map<string, boolean>();
  for (const m of tag.matchAll(/^\s+(?:\{(on[a-z]+)\}|(on[a-z]+)=\{(.*))$/gm))
    out.set(m[1] ?? m[2], !/^(async )?\([^)]*\) => \{\}\}$/.test(m[3] ?? ''));
  return out;
}

it('Pane’s list of what it asks is read', () => {
  expect(asks.length).toBeGreaterThan(10);
  expect(asks).toContain('onopenrecipe');
});

for (const [name, source] of [
  ['Feature.svelte', feature],
  ['Shell.svelte', shell],
] as const)
  it(`${name} answers everything a pane can ask, or says why not`, () => {
    const given = answers(source);
    const dead = asks.filter((a) => !given.get(a));
    // Left out with no reason written: a control that does nothing, or is not shown at all.
    expect(dead.filter((a) => !WHY[name][a])).toEqual([]);
    // And a reason for what is answered after all is out of date.
    expect(Object.keys(WHY[name]).filter((a) => !dead.includes(a))).toEqual([]);
  });
