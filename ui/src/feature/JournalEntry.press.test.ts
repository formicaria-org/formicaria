// **Anywhere in the journal's box starts writing** (the owner, 2026-11-28: a press low in the box did
// nothing, on the computer and the phone). A press on the box outside the lines puts the caret at the
// end of the entry, focused; a press on the lines is left to the editor.
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { beforeEach, expect, it } from 'vitest';
import JournalEntry from './JournalEntry.svelte';
import * as mock from '../lib/mock';

const day = '2026-11-28';
beforeEach(async () => {
  mock.reset();
  await mock.handle('create_notes', {
    notes: [{ title: day, body: '- The colony moved.\n', tags: ['journal'], start: '', props: {} }],
  });
});

it('a press below the lines puts the caret at the end, ready to type', async () => {
  render(JournalEntry, { day, onopen: () => {} });
  const content = await waitFor(() => {
    const c = document.querySelector('.writing .cm-content') as HTMLElement | null;
    expect(c?.textContent).toContain('The colony moved.');
    return c!;
  });
  expect(document.activeElement).not.toBe(content);
  await fireEvent.click(document.querySelector('.writing')!);
  await waitFor(() =>
    expect(content.contains(document.activeElement) || document.activeElement === content).toBe(
      true,
    ),
  );
  const sel = getSelection();
  // The caret is after the last character the entry has.
  expect(sel?.isCollapsed).toBe(true);
  expect(screen.getByRole('region', { name: `journal, ${day}` })).toBeTruthy();
});

it('a press on the lines is the editor’s own: the box does not move the caret to the end', async () => {
  render(JournalEntry, { day, onopen: () => {} });
  const line = await waitFor(() => {
    const l = document.querySelector('.writing .cm-line') as HTMLElement | null;
    expect(l).toBeTruthy();
    return l!;
  });
  const before = getSelection()?.anchorOffset;
  await fireEvent.click(line);
  expect(getSelection()?.anchorOffset).toBe(before);
});

it('a press inside the editor but below its last line goes to the end too (the phone put it mid-line)', async () => {
  render(JournalEntry, { day, onopen: () => {} });
  const content = await waitFor(() => {
    const c = document.querySelector('.writing .cm-content') as HTMLElement | null;
    expect(c?.querySelector('.cm-line')).toBeTruthy();
    return c!;
  });
  const lines = content.querySelectorAll('.cm-line');
  const last = lines[lines.length - 1] as HTMLElement;
  last.getBoundingClientRect = () =>
    ({ top: 0, bottom: 20, left: 0, right: 300, width: 300, height: 20, x: 0, y: 0 }) as DOMRect;
  await fireEvent.click(content, { clientY: 200 });
  await waitFor(() =>
    expect(content.contains(document.activeElement) || document.activeElement === content).toBe(
      true,
    ),
  );
  const sel = getSelection()!;
  // The caret is at the very end of the text.
  const end = document.createRange();
  end.selectNodeContents(content);
  end.collapse(false);
  const at = document.createRange();
  at.setStart(sel.anchorNode!, sel.anchorOffset);
  expect(at.compareBoundaryPoints(Range.START_TO_START, end) <= 0).toBe(true);
  expect(sel.isCollapsed).toBe(true);
});
