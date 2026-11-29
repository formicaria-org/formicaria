import { describe, expect, it } from 'vitest';
import { fromNote, fromShared, piecesMarkdown } from './piece';

const ID = '01JD0000000000000000000000';

describe('one piece for whatever moves into a note', () => {
  it('a passage of a note keeps a link back to it', () => {
    const p = fromNote(
      { id: ID, title: 'Field notes', body: 'Ants at the gate.' },
      'Ants at the gate.',
      '2026-11-16',
    );
    // The link names the place by its words (`place.ts`), as a web quote's does.
    expect(p.md).toBe(
      `> Ants at the gate.\n>\n> — [Field notes](note:${ID}#:~:text=Ants%20at%20the%20gate.), 2026-11-16`,
    );
    expect(p.source).toEqual({ kind: 'study', address: `note:${ID}`, title: 'Field notes' });
  });

  it('nothing selected: a mail gives its latest message, another note a link to it', () => {
    const mail = fromNote(
      {
        id: ID,
        title: 'Lab visit',
        body: '### Ada\n\nTuesday?\n\n### Ben\n\nTuesday works.\n',
        kind_key: 'conversation',
        props: { mail_last: '2026-11-11 10:00' },
      },
      '',
      'x',
    );
    expect(mail.md).toContain('> Tuesday works.');
    expect(mail.md).toContain(`— [Mail: Lab visit](note:${ID}), 2026-11-11`);
    expect(fromNote({ id: ID, title: 'Plan', body: 'x' }, '', 'x').md).toBe(`[Plan](note:${ID})`);
  });

  it('pieces from different places read as one block', () => {
    const a = fromShared({ text: 'https://a.org/ants', subject: 'Ants' }, 'T');
    const b = fromNote({ id: ID, title: 'Plan', body: 'x' }, '', 'T');
    expect(piecesMarkdown([a, b])).toBe(`[Ants](https://a.org/ants), T\n\n[Plan](note:${ID})`);
  });
});

describe('a highlight quoted with `((`', () => {
  it('names a paper by its authors and year, anything else by its title', async () => {
    const { sourceLabel } = await import('./piece');
    expect(sourceLabel('Attention', 'Vaswani, Ashish; Shazeer, Noam; Parmar, Niki', '2017')).toBe(
      'Vaswani et al. 2017',
    );
    expect(sourceLabel('X', 'Ada Lovelace; Charles Babbage', '1843')).toBe(
      'Lovelace and Babbage 1843',
    );
    expect(sourceLabel('X', 'Lovelace, Ada', '')).toBe('Lovelace');
    expect(sourceLabel('Field [notes]')).toBe('Field notes');
  });

  it('links to the words in a note, or to a PDF page', async () => {
    const { quoteOf } = await import('./piece');
    expect(
      quoteOf({ note: ID, title: 'Field notes', text: 'ants carry leaves' }, '2026-11-29'),
    ).toBe(
      `> ants carry leaves\n>\n> — [Field notes](note:${ID}#:~:text=ants%20carry%20leaves), 2026-11-29`,
    );
    const place = 'asset:sha256-ab#page=4&search=the%20words&phrase=true';
    expect(
      quoteOf(
        { note: ID, title: 'Paper', text: 'the words', place, authors: 'Ng, A', year: '2020' },
        'T',
      ),
    ).toBe(`> the words\n>\n> — [Ng 2020, p. 4](${place}), T`);
  });
});
