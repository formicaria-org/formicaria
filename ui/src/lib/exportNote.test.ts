import { afterEach, expect, it, vi } from 'vitest';
import { exportPdf } from './exportNote';

afterEach(() => {
  document.body.replaceChildren();
  delete document.documentElement.dataset.theme;
});

/// **The whole note is printed, alone, and the page is as it was after** (2026-12-19): the note scrolls
/// inside its page, so printing the page itself gave the part on the screen and nothing below it.
it('prints a whole copy of the note, in light, and leaves nothing behind', async () => {
  document.documentElement.dataset.theme = 'dark';
  const read = document.createElement('div');
  read.className = 'read recall';
  read.innerHTML = '<p>First.</p><p>Last.</p>';
  document.body.append(read);
  const seen: Record<string, unknown> = {};
  vi.stubGlobal('print', () => {
    const page = document.querySelector('body > .print-page');
    seen.text = page?.textContent;
    seen.recall = !!page?.querySelector('.recall');
    seen.theme = document.documentElement.dataset.theme;
    seen.printing = document.documentElement.classList.contains('printing');
  });
  await exportPdf('My note', read);
  expect(seen).toEqual({
    text: 'My noteFirst.Last.',
    recall: false,
    theme: 'light',
    printing: true,
  });
  expect(document.querySelector('.print-page')).toBeNull();
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(document.documentElement.classList.contains('printing')).toBe(false);
});

it('puts the page back when printing fails', async () => {
  vi.stubGlobal('print', () => {
    throw new Error('no printer');
  });
  const read = document.createElement('div');
  await expect(exportPdf('A', read)).rejects.toThrow('no printer');
  expect(document.querySelector('.print-page')).toBeNull();
  expect(document.documentElement.dataset.theme).toBeUndefined();
});
