// **Highlight from the read view, and take it away again** (`highlight.ts`, `decisions.md`
// 2026-11-29). The selection's button hands the range to the note's pane (`fm-highlight`); the pane
// writes `==words==` into the text through the same save path as a checkbox, and a tap on the mark
// offers *Remove highlight*.
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  getNote,
  updateBody,
  thread,
  discussions,
  proposalFor,
  agentActivity,
  onlineAgents,
  backlinks,
  highlights,
  setProperties,
} = vi.hoisted(() => ({
  getNote: vi.fn(),
  updateBody: vi.fn(),
  thread: vi.fn(),
  discussions: vi.fn(),
  proposalFor: vi.fn(),
  agentActivity: vi.fn(),
  onlineAgents: vi.fn(),
  backlinks: vi.fn(),
  highlights: vi.fn(),
  setProperties: vi.fn(),
}));
vi.mock('./ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ipc')>()),
  getNote,
  updateBody,
  thread,
  discussions,
  proposalFor,
  agentActivity,
  onlineAgents,
  backlinks,
  highlights,
  setProperties,
}));

import NotePanel from './NotePanel.svelte';

const ID = 'M0CK0000000000000000000077';
const BODY = 'Reading notes.\n\nAttention is all you need, the paper says. And attention again.';

function noteWith(body: string, version: string) {
  return {
    id: ID,
    type: 'note',
    title: 'Reading',
    status: null,
    due: null,
    start: null,
    hard: false,
    created: '2026-11-29T10:00:00Z',
    updated: '2026-11-29T10:00:00Z',
    tags: [],
    assets: [],
    props: {},
    vault: 'personal',
    body,
    version,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  getNote.mockResolvedValue(noteWith(BODY, 'mock-v1'));
  updateBody.mockResolvedValue('mock-v2');
  thread.mockResolvedValue({ messages: [], count: 0 });
  discussions.mockResolvedValue([]);
  proposalFor.mockResolvedValue(null);
  onlineAgents.mockResolvedValue([]);
  backlinks.mockResolvedValue([]);
  agentActivity.mockResolvedValue({ active: false });
});

/** Select `words` (the `nth` time they appear) in the read view and ask the pane to highlight. */
async function highlight(view: HTMLElement, words: string, nth = 0) {
  const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    let at = (n.textContent ?? '').indexOf(words);
    while (at >= 0 && seen < nth) {
      seen++;
      at = (n.textContent ?? '').indexOf(words, at + 1);
    }
    if (at >= 0) {
      const range = document.createRange();
      range.setStart(n, at);
      range.setEnd(n, at + words.length);
      return new Promise<{ ok: boolean; text: string }>((reply) =>
        view.dispatchEvent(new CustomEvent('fm-highlight', { detail: { range, reply } })),
      );
    }
  }
  throw new Error(`"${words}" is not in the read view`);
}

describe('highlights in the read view', () => {
  it('writes ==words== at the selected occurrence, and a tap on the mark removes it', async () => {
    const { container } = render(NotePanel, { props: { id: ID, onclose: () => {} } });
    const view = await waitFor(() => {
      const v = container.querySelector<HTMLElement>('.read[data-highlights]');
      expect(v?.textContent).toContain('attention again');
      return v!;
    });

    const said = await highlight(view, 'attention', 0);
    expect(said).toEqual({ ok: true, text: 'Highlighted' });
    const marked =
      'Reading notes.\n\nAttention is all you need, the paper says. And ==attention== again.';
    expect(updateBody).toHaveBeenLastCalledWith(ID, marked, 'mock-v1');

    // The mark is drawn; a tap offers Remove, which puts the text back.
    const mark = await waitFor(() => {
      const m = view.querySelector('mark');
      expect(m?.textContent).toBe('attention');
      return m!;
    });
    await fireEvent.click(mark);
    await fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove highlight' }));
    await waitFor(() => expect(updateBody).toHaveBeenLastCalledWith(ID, BODY, 'mock-v2'));
  });

  it('says so, and writes nothing, when the words cannot be placed for sure', async () => {
    getNote.mockResolvedValue(noteWith('```\nsome code here\n```', 'mock-v1'));
    const { container } = render(NotePanel, { props: { id: ID, onclose: () => {} } });
    const view = await waitFor(() => {
      const v = container.querySelector<HTMLElement>('.read[data-highlights]');
      expect(v?.textContent).toContain('code here');
      return v!;
    });
    const said = await highlight(view, 'code here');
    expect(said.ok).toBe(false);
    expect(updateBody).not.toHaveBeenCalled();
  });
});

describe('`((` in the editor', () => {
  it('lists highlights, filters them as you type, and puts one in as a quote with a link back', async () => {
    const SOURCE = '01JD0000000000000000000009';
    highlights.mockResolvedValue([
      { note: SOURCE, title: 'Field notes', kind: 'study', text: 'ants carry leaves home' },
      { note: SOURCE, title: 'Field notes', kind: 'study', text: 'the queen stays below' },
    ]);
    getNote.mockResolvedValue(noteWith('My draft.', 'mock-v1'));
    const { container } = render(NotePanel, { props: { id: ID, onclose: () => {} } });
    const view = await waitFor(() => {
      const v = container.querySelector<HTMLElement>('.read');
      expect(v?.textContent).toContain('My draft.');
      return v!;
    });
    await fireEvent.click(view);
    const body = (await screen.findByLabelText('note body (Markdown)')) as HTMLTextAreaElement;

    const typed = 'My draft.\n((queen';
    body.value = typed;
    body.selectionStart = body.selectionEnd = typed.length;
    await fireEvent.input(body, { target: { value: typed } });
    const option = await screen.findByRole('option', { name: /the queen stays below/ });
    expect(screen.queryByRole('option', { name: /ants carry/ })).toBeNull();
    expect(highlights).toHaveBeenCalledTimes(1);
    expect(option).toBeTruthy();

    await fireEvent.keyDown(body, { key: 'Enter' });
    await waitFor(() =>
      expect(body.value).toMatch(
        new RegExp(
          '^My draft\\.\\n\\n> the queen stays below\\n>\\n> — \\[Field notes\\]\\(note:' +
            SOURCE +
            '#:~:text=the%20queen%20stays%20below\\), \\d{4}-\\d{2}-\\d{2}\\n$',
        ),
      ),
    );
  });
});

describe('Recall, then review', () => {
  it('covers highlights and answers, shows them on a tap, and Good sets the next review', async () => {
    setProperties.mockResolvedValue({ previous: { review: null, review_gap: null } });
    getNote.mockResolvedValue(
      noteWith('Ants ==carry leaves== home.\n\n- What do ants farm? :: fungus', 'mock-v1'),
    );
    const { container } = render(NotePanel, { props: { id: ID, onclose: () => {} } });
    const view = await waitFor(() => {
      const v = container.querySelector<HTMLElement>('.read');
      expect(v?.querySelector('mark')).toBeTruthy();
      return v!;
    });
    await fireEvent.click(screen.getByRole('button', { name: 'note options' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Recall' }));

    await screen.findByText('2 of 2 hidden');
    const answer = view.querySelector<HTMLElement>('.recall-answer')!;
    expect(answer.textContent).toBe('fungus');
    expect(view.classList.contains('recall')).toBe(true);

    // A tap shows that one, and edits nothing.
    await fireEvent.click(view.querySelector('mark')!);
    await screen.findByText('1 of 2 hidden');
    expect(screen.queryByLabelText('note body (Markdown)')).toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Good' }));
    await waitFor(() => expect(setProperties).toHaveBeenCalledTimes(1));
    const [id, props] = setProperties.mock.calls[0];
    expect(id).toBe(ID);
    expect(props.review_gap).toBe('3');
    expect(props.review).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // Left: the note reads as written again.
    expect(view.classList.contains('recall')).toBe(false);
    expect(view.querySelector('.recall-answer')).toBeNull();
  });
});
