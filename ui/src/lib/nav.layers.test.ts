// A menu opened and closed over a layer leaves the stack as it found it (2026-11-29, found by the menu
// guard: after ⋯ was opened and closed in Recall, leaving Recall stepped back past the note).
import { afterEach, beforeEach, expect, test } from 'vitest';
import * as nav from './nav.svelte';

const board = { kind: 'board' };
const note = (id: string) => ({ kind: 'note', noteId: id });
const state = () => history.state as { nav: { kind: string; noteId?: string }; layer?: string };
const onPop = (e: PopStateEvent) => void nav.popped(e.state);
beforeEach(() => {
  nav.reset();
  nav.start(board);
  window.addEventListener('popstate', onPop);
});
afterEach(async () => {
  await nav.idle();
  window.removeEventListener('popstate', onPop);
});

test('a menu opened and closed over a layer, then the layer closed: back on the note', async () => {
  nav.visit(note('a'));
  nav.visit(note('b'));
  await nav.idle();
  nav.openLayer('recall', () => undefined);
  await nav.idle();
  nav.openLayer('options', () => undefined);
  await nav.idle();
  nav.closeLayer('options');
  await nav.idle();
  expect(state().layer).toBe('recall');
  nav.closeLayer('recall');
  await nav.idle();
  expect(state().layer).toBeUndefined();
  expect(state().nav.noteId).toBe('b');
});
