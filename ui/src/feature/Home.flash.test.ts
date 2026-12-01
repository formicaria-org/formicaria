// **Home draws the person's Home, never another one first** (2026-12-01). Coming back to Home drew the
// Home generated from use until the person's own was read, then swapped: a different page for a
// moment. These pin both halves: before any read no card is drawn, and once Home has been read it
// is drawn at once on the way back.
import { render, screen, within } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import HomeView from './HomeView.svelte';
import * as mock from '../lib/mock';
import { resetShownVaults } from '../lib/shownVaults.svelte';
import { defaultRoom, saveHome, type Card } from '../lib/home';

beforeEach(async () => {
  mock.reset();
  resetShownVaults();
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList?.contains('home') ? 1200 : 0;
  });
  // A task, so the generated Home would have its board and what is due — and *Continue*.
  await mock.handle('create_notes', {
    notes: [{ title: 'Write the methods', body: '', props: { status: 'todo' } }],
  });
  // The person's own Home: what is due, and nothing else.
  const due: Card = {
    ref: 'due',
    label: '',
    size: 'summary',
    phone: true,
    ...defaultRoom('due', 'summary'),
  };
  await saveHome({ cards: [due], text: '' }, null);
});
afterEach(() => vi.restoreAllMocks());

const show = () => render(HomeView, { go: () => {}, onopen: () => {} });
const shownCards = () =>
  within(screen.getByRole('list', { name: 'home cards shown' })).queryAllByRole('listitem');

it('the generated Home is never drawn in place of the person’s, from the first frame to the last', async () => {
  const seen: string[] = [];
  const watch = new MutationObserver(() => {
    if (/Continue/.test(document.body.textContent ?? '')) seen.push('Continue');
  });
  watch.observe(document.body, { childList: true, subtree: true, characterData: true });
  show();
  // Before the read lands: no card at all, rather than the wrong ones.
  expect(shownCards()).toHaveLength(0);
  await vi.waitFor(() => expect(shownCards().length).toBeGreaterThan(0));
  watch.disconnect();
  expect(seen, 'a generated card was drawn before the person’s Home').toEqual([]);
});

it('back on Home, the last Home is drawn at once, before any read', async () => {
  const first = show();
  await vi.waitFor(() => expect(shownCards().length).toBeGreaterThan(0));
  const before = shownCards().length;
  first.unmount();
  show();
  // Synchronously, in the first frame: what was there before.
  expect(shownCards()).toHaveLength(before);
  expect(document.body.textContent).not.toMatch(/Continue/);
});
