// A window brought back to the front is where it was left, not at its top (2026-12-15).
import { describe, expect, it } from 'vitest';
import { keepScroll } from './keepScroll';

function setup() {
  const cell = document.createElement('div');
  const box = document.createElement('div');
  cell.appendChild(box);
  document.body.appendChild(cell);
  // jsdom lays nothing out: say the cell is on the screen, as a browser would.
  let shown = true;
  cell.getClientRects = () => (shown ? [{}] : []) as unknown as DOMRectList;
  const action = keepScroll(cell, true);
  const scroll = (top: number) => {
    box.scrollTop = top;
    box.dispatchEvent(new Event('scroll'));
  };
  return { cell, box, action, scroll, hide: (h: boolean) => (shown = !h) };
}

describe('keepScroll', () => {
  it('puts a box back where it was when its window comes to the front again', () => {
    const { box, action, scroll, hide } = setup();
    scroll(640);
    action.update(false);
    hide(true);
    box.scrollTop = 0; // what a browser does to a box it stopped laying out
    hide(false);
    action.update(true);
    expect(box.scrollTop).toBe(640);
  });

  it('ignores what a hidden window reads, and leaves a box that kept its place alone', () => {
    const { box, action, scroll, hide } = setup();
    scroll(300);
    action.update(false);
    hide(true);
    scroll(0); // a scroll seen while hidden is not a place the reader chose
    hide(false);
    box.scrollTop = 120; // the reader moved it since, or the browser kept it
    action.update(true);
    expect(box.scrollTop).toBe(120);
  });

  it('does nothing while the window simply stays in front', () => {
    const { box, action, scroll } = setup();
    scroll(200);
    box.scrollTop = 0; // scrolled back to the top by the reader
    box.dispatchEvent(new Event('scroll'));
    action.update(true);
    expect(box.scrollTop).toBe(0);
  });
});
