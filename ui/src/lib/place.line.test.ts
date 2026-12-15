// Closing the editor keeps the reader's place (2026-12-15): the line the editor showed is found again
// in the reading view by its words, its Markdown taken off.
import { describe, expect, it } from 'vitest';
import { findQuote, lineQuote } from './place';

describe('lineQuote', () => {
  it('takes the Markdown off a line so its words match what is drawn', () => {
    expect(lineQuote('## Results of the **second** run')).toEqual({
      start: 'Results of the second run',
    });
    expect(lineQuote('- [x] Order the [new reagents](https://example.org) today')).toEqual({
      start: 'Order the new reagents today',
    });
    expect(lineQuote('> Quoted, with `code` and ==marks==')).toEqual({
      start: 'Quoted, with code and marks',
    });
    expect(
      lineQuote('one two three four five six seven eight nine ten')!.start.split(' '),
    ).toHaveLength(8);
  });

  it('gives nothing for a line too bare to be found again', () => {
    expect(lineQuote('')).toBeNull();
    expect(lineQuote('---')).toBeNull();
    expect(lineQuote('- ok')).toBeNull();
    expect(lineQuote('![a photo](asset:sha256:abc)')).toBeNull();
  });

  it('finds the drawn line in a reading view', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<h2>Intro</h2><p>Some text.</p><h2>Results of the <strong>second</strong> run</h2>' +
      '<ul><li>Order the <a href="#">new reagents</a> today</li></ul>';
    const r = findQuote(root, lineQuote('## Results of the **second** run')!)!;
    expect(r.startContainer.parentElement!.tagName).toBe('H2');
    const r2 = findQuote(root, lineQuote('- [ ] Order the [new reagents](x) today')!)!;
    expect(r2.startContainer.parentElement!.tagName).toBe('LI');
  });
});
