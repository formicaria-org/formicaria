import { describe, expect, it } from 'vitest';
import { countShown, plain, sourceRange, spans, unwrap, wrap } from './highlight';
import fixtures from './highlight.fixtures.json';

/** Highlight `selected` (its `nth` occurrence on screen) the way the read view does. */
function highlight(draft: string, selected: string, nth = 0, screen = plain(draft)): string | null {
  const r = sourceRange(draft, selected, nth, countShown(screen, selected));
  return r && wrap(draft, r.from, r.to);
}

describe('highlight: placing the selection in the text', () => {
  it('marks plain words', () => {
    expect(highlight('Attention is all you need, they said.', 'all you need')).toBe(
      'Attention is ==all you need==, they said.',
    );
  });

  it('takes whole words when a selection starts or ends inside one', () => {
    expect(highlight('Attention is all you need.', 'tention is al')).toBe(
      '==Attention is all== you need.',
    );
  });

  it('crosses emphasis without breaking it', () => {
    expect(highlight('one **two three** four', 'three four')).toBe('one ==**two three** four==');
  });

  it('crosses a link, keeping the link whole', () => {
    expect(highlight('see [the paper](https://example.org/p) for more', 'see the paper')).toBe(
      '==see [the paper](https://example.org/p)== for more',
    );
  });

  it('tells a repeated phrase apart by its ordinal', () => {
    const d = 'the cat sat. Then the cat ran.';
    expect(highlight(d, 'the cat', 1)).toBe('the cat sat. Then ==the cat== ran.');
    expect(highlight(d, 'the cat', 0)).toBe('==the cat== sat. Then the cat ran.');
  });

  it('puts one pair per line across paragraphs and list items', () => {
    expect(highlight('first para end\n\nsecond para', 'end second')).toBe(
      'first para ==end==\n\n==second== para',
    );
    expect(highlight('- alpha beta\n- gamma delta', 'beta gamma')).toBe(
      '- alpha ==beta==\n- ==gamma== delta',
    );
  });

  it('merges with a highlight it touches', () => {
    expect(highlight('one ==two three== four five', 'three four')).toBe(
      'one ==two three four== five',
    );
  });

  it('refuses inside a code block', () => {
    expect(highlight('```\nsome code here\n```', 'code here', 0, 'some code here')).toBeNull();
  });

  it('refuses when the screen and the text disagree on how often the words occur', () => {
    // An embed or a chip shows the words once more than the text holds them.
    const r = sourceRange('a phrase here', 'a phrase', 0, 2);
    expect(r).toBeNull();
  });

  it('ignores words inside a link address', () => {
    const d = 'read [it](https://x.org/deep-reading) on deep reading';
    expect(sourceRange(d, 'deep reading', 0, 1)).toEqual({
      from: d.lastIndexOf('deep'),
      to: d.length,
    });
  });
});

describe('highlight: removing and listing', () => {
  it('unwraps the nth highlight only', () => {
    expect(unwrap('==a== and ==b==', 1)).toBe('==a== and b');
    expect(unwrap('==a==', 3)).toBeNull();
  });

  it('lists highlights as the shared fixtures say', () => {
    for (const c of fixtures.spans) {
      const got = spans(c.body).map((s) =>
        s.place ? { text: s.text, place: s.place } : { text: s.text },
      );
      expect(got, c.body).toEqual(c.spans);
    }
  });

  it('round-trips: highlight then unwrap gives the text back', () => {
    const d = 'Some text worth keeping, and more.';
    const h = highlight(d, 'worth keeping')!;
    expect(unwrap(h, 0)).toBe(d);
  });
});
