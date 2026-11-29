import { describe, expect, it } from 'vitest';
import { expectArrival, findQuote, fragmentQuote, parsePlace, takeArrival } from './place';
import { textFragment } from './web/clip';

const ID = '01JD0000000000000000000000';

describe('a place in a note, found by its words', () => {
  it('reads the words back out of the link a quote is given', () => {
    const short = `note:${ID}${textFragment('', 'Ants at the gate.')}`;
    expect(parsePlace(short)).toEqual({ id: ID, quote: { start: 'Ants at the gate.' } });
    const long = `note:${ID}${textFragment('', 'one two three four five six seven eight nine ten eleven twelve')}`;
    expect(parsePlace(long)?.quote).toEqual({
      start: 'one two three four five',
      end: 'eight nine ten eleven twelve',
    });
    expect(parsePlace(`note:${ID}`)).toEqual({ id: ID, quote: null });
    expect(parsePlace('https://example.org')).toBeNull();
  });

  it('drops a fragment prefix and suffix', () => {
    expect(fragmentQuote(':~:text=before-,the%20words,-after')).toEqual({ start: 'the words' });
  });

  it('finds the words across elements, whatever the case and spacing', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>The <strong>ants</strong> carry\n leaves home at dusk.</p>';
    const r = findQuote(root, { start: 'ants carry leaves' })!;
    expect(r.toString()).toBe('ants carry\n leaves');
    const span = findQuote(root, { start: 'The ants', end: 'at dusk.' })!;
    expect(span.toString()).toBe('The ants carry\n leaves home at dusk.');
  });

  it('says nothing is there when the words are gone, and skips embedded notes', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>Other words.</p><div class="note-embed"><p>the words</p></div>';
    expect(findQuote(root, { start: 'the words' })).toBeNull();
  });

  it('keeps the words for the note that opens, once', () => {
    expectArrival(ID, { start: 'the words' });
    expect(takeArrival('01JD0000000000000000000001')).toBeNull();
    expect(takeArrival(ID)).toEqual({ start: 'the words' });
    expect(takeArrival(ID)).toBeNull();
  });
});

describe('the read view keeps the place on a note chip', () => {
  it('resolves the id before the fragment, and keeps the fragment for the click', async () => {
    const { renderInto } = await import('./render');
    const el = document.createElement('div');
    const asked: string[] = [];
    await renderInto(
      el,
      `> the words\n>\n> — [Field notes](note:${ID}#:~:text=the%20words), 2026-11-29`,
      async () => null,
      async (id) => (asked.push(id), { id, type: 'note', title: 'Field notes', status: null }),
    );
    expect(asked).toEqual([ID]);
    const chip = el.querySelector<HTMLElement>('.note-chip')!;
    expect(chip.dataset.noteId).toBe(ID);
    expect(chip.dataset.place).toBe(':~:text=the%20words');
  });
});
