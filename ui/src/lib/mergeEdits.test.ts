import { describe, expect, it } from 'vitest';
import { mergeEdits } from './mergeEdits';

const base = 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.';

describe('two edits of one note', () => {
  it('words typed in the middle, a passage added at the end: both kept', () => {
    const mine = base.replace('Second paragraph.', 'Second paragraph, written on.');
    const theirs = `${base}\n\nBrought in from a page.`;
    expect(mergeEdits(base, mine, theirs)).toBe(
      'First paragraph.\n\nSecond paragraph, written on.\n\nThird paragraph.\n\nBrought in from a page.',
    );
  });

  it('the same, the other way round: their edit before mine', () => {
    const mine = `${base}\n\nmy last line`;
    const theirs = base.replace('First', 'The first');
    expect(mergeEdits(base, mine, theirs)).toBe(
      `${base.replace('First', 'The first')}\n\nmy last line`,
    );
  });

  it('an edit on one side only is that edit', () => {
    const changed = base.replace('Third', 'The third');
    expect(mergeEdits(base, base, changed)).toBe(changed);
    expect(mergeEdits(base, changed, base)).toBe(changed);
    expect(mergeEdits(base, changed, changed)).toBe(changed);
  });

  it('a deletion beside an addition far from it', () => {
    const mine = base.replace('First paragraph.\n\n', '');
    const theirs = `${base}\n\nadded`;
    expect(mergeEdits(base, mine, theirs)).toBe('Second paragraph.\n\nThird paragraph.\n\nadded');
  });

  it('both changing the same words: left to the person', () => {
    expect(
      mergeEdits(base, base.replace('Second', 'My second'), base.replace('Second', 'Their second')),
    ).toBeNull();
  });

  it('both adding at the same place, or edits that touch: left to the person', () => {
    expect(mergeEdits(base, `${base} mine`, `${base} theirs`)).toBeNull();
    expect(mergeEdits('abcdef', 'abXdef', 'abcYef')).toBeNull();
  });

  it('what is put together holds every word of both sides', () => {
    const words = base.split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      for (let j = 0; j < words.length; j++) {
        if (Math.abs(i - j) < 2) continue;
        const mine = words.map((w, k) => (k === i ? `${w}-mine` : w)).join(' ');
        const theirs = words.map((w, k) => (k === j ? `${w}-theirs` : w)).join(' ');
        const both = words
          .map((w, k) => (k === i ? `${w}-mine` : k === j ? `${w}-theirs` : w))
          .join(' ');
        expect(mergeEdits(words.join(' '), mine, theirs)).toBe(both);
      }
    }
  });
});
