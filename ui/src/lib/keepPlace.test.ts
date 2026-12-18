// A page comes back where it was left. jsdom lays nothing out, so heights are given by hand; the real
// thing is walked in formicaria's browser (`usability-check`, *place* and *session*).
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { keepItem, keepLine, keepPlace, keptItem, keptLine } from './keepPlace';

function page(height = 5000) {
  document.body.innerHTML = '<div id="root"><div class="box s-1"><p>text</p></div></div>';
  const root = document.getElementById('root')!;
  const box = root.firstElementChild as HTMLElement;
  let h = height;
  Object.defineProperty(box, 'clientHeight', { get: () => 500 });
  Object.defineProperty(box, 'scrollHeight', { get: () => h });
  return { root, box, grow: (n: number) => (h = n) };
}
function scroll(box: HTMLElement, top: number) {
  box.scrollTop = top;
  box.dispatchEvent(new Event('scroll'));
}
beforeEach(() => {
  sessionStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

function leftAt(top: number, key = '/f/note/a') {
  const p = page();
  const a = keepPlace(p.root, { key, back: true });
  scroll(p.box, top);
  a.destroy();
}

it('drawn again, the box is where it was, once its content has arrived', () => {
  leftAt(1200);
  const p = page(500);
  keepPlace(p.root, { key: '/f/note/a', back: true });
  vi.advanceTimersByTime(100);
  p.box.scrollTop = 0; // too short yet: a browser would have clamped it
  p.grow(5000);
  vi.advanceTimersByTime(100);
  expect(p.box.scrollTop).toBe(1200);
});

it('opened anew, or another page: at its start', () => {
  leftAt(1200);
  const p = page();
  keepPlace(p.root, { key: '/f/note/a', back: false });
  vi.advanceTimersByTime(500);
  expect(p.box.scrollTop).toBe(0);
  keepPlace(p.root, { key: '/f/note/b', back: true });
  vi.advanceTimersByTime(500);
  expect(p.box.scrollTop).toBe(0);
});

it('the person moving it ends the return', () => {
  leftAt(1200);
  const p = page(500);
  keepPlace(p.root, { key: '/f/note/a', back: true });
  p.box.dispatchEvent(new Event('wheel', { bubbles: true }));
  p.box.scrollTop = 40;
  p.grow(5000);
  vi.advanceTimersByTime(500);
  expect(p.box.scrollTop).toBe(40);
});

it('a link to words in the note wins', () => {
  leftAt(1200);
  sessionStorage.setItem('fm-arrival', JSON.stringify({ id: 'a' }));
  const p = page();
  keepPlace(p.root, { key: '/f/note/a', back: true });
  vi.advanceTimersByTime(500);
  expect(p.box.scrollTop).toBe(0);
});

it('a note being written is kept by its line, not by pixels', () => {
  const p = page();
  const a = keepPlace(p.root, { key: '/f/note/a', back: true });
  scroll(p.box, 900);
  p.box.innerHTML = '<div class="cm-editor"></div>';
  scroll(p.box, 1500);
  a.destroy();
  expect(JSON.parse(sessionStorage.getItem('fm-places')!)).toEqual({});
  keepLine('a', { start: 'the words' });
  expect(keptLine('a')).toEqual({ start: 'the words' });
  expect(keptLine('b')).toBeNull();
  keepLine('a', null);
  expect(keptLine('a')).toBeNull();
});

it('the note beside a page is kept for that page only', () => {
  keepItem('/f/home', 'a');
  expect(keptItem('/f/home')).toBe('a');
  expect(keptItem('/f/today')).toBeNull();
  keepItem('/f/home', null);
  expect(keptItem('/f/home')).toBeNull();
});
