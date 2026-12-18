import { afterEach, expect, it } from 'vitest';
import { inSide } from './side';

afterEach(() => {
  sessionStorage.clear();
  history.replaceState(null, '', '/');
});

it('a page is the panel’s only when the browser opened it so, and stays so as it moves on', () => {
  history.replaceState(null, '', '/f/note/01ARZ3NDEKTSV4RRFFQ69G5FAV');
  expect(inSide()).toBe(false);
  history.replaceState(null, '', '/f/new?side');
  expect(inSide()).toBe(true);
  history.replaceState(null, '', '/f/note/01ARZ3NDEKTSV4RRFFQ69G5FAV');
  expect(inSide()).toBe(true);
});
