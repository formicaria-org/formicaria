// **Home's *To review*** (`review.ts`, `decisions.md` 2026-11-29): the notes whose review day has
// come, on the generated Home only while there are some; each opens in Recall.
import { render, screen, fireEvent, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import HomeView from './HomeView.svelte';
import * as mock from '../lib/mock';
import { resetShownVaults } from '../lib/shownVaults.svelte';
import { takeRecall } from '../lib/review';
import { appToday } from '../lib/appTime';
import type { ObjectMeta } from '../lib/types';

beforeEach(() => {
  mock.reset();
  resetShownVaults();
});
afterEach(() => vi.restoreAllMocks());

it('shows no card while nothing is due for review', async () => {
  render(HomeView, { go: () => {}, onopen: () => {} });
  await waitFor(() => expect(document.querySelector('[data-ref="journal"]')).toBeTruthy());
  expect(document.querySelector('[data-ref="review"]')).toBeNull();
});

it('lists a note whose review day has come, and opens it in Recall', async () => {
  const [n] = await mock.handle<ObjectMeta[]>('create_notes', {
    notes: [{ title: 'Reading on ants', body: 'Ants ==carry leaves==.', props: {} }],
  });
  await mock.handle('set_properties', { id: n.id, props: { review: appToday(), review_gap: '3' } });
  const onopen = vi.fn();
  render(HomeView, { go: () => {}, onopen });
  await screen.findByText('To review');
  const card = document.querySelector<HTMLElement>('[data-ref="review"]')!;
  await fireEvent.click(await within(card).findByRole('button', { name: 'Reading on ants' }));
  expect(onopen).toHaveBeenCalledWith(n.id);
  expect(takeRecall(n.id)).toBe(true);
});
