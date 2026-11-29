import { describe, expect, it } from 'vitest';
import { addDays, expectRecall, gapOf, next, reviewProps, takeRecall } from './review';

describe('the review schedule', () => {
  it('starts at 1, 3 or 7 days', () => {
    expect(next(null, 'again', '2026-11-29')).toEqual({ review: '2026-11-30', gap: 1 });
    expect(next(null, 'good', '2026-11-29')).toEqual({ review: '2026-12-02', gap: 3 });
    expect(next(null, 'easy', '2026-11-29')).toEqual({ review: '2026-12-06', gap: 7 });
  });

  it('then doubles on Good, triples on Easy, starts over on Again, and stops at a year', () => {
    expect(next(3, 'good', '2026-12-02').gap).toBe(6);
    expect(next(6, 'easy', '2026-12-08').gap).toBe(18);
    expect(next(40, 'again', '2027-01-01').gap).toBe(1);
    expect(next(200, 'easy', '2027-01-01').gap).toBe(365);
  });

  it('crosses months and years as calendar days', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('writes the gap as text and reads either form back', () => {
    expect(reviewProps(3, 'good', '2026-12-02')).toEqual({ review: '2026-12-08', review_gap: '6' });
    expect(gapOf('6')).toBe(6);
    expect(gapOf(6)).toBe(6);
    expect(gapOf('')).toBeNull();
    expect(gapOf(undefined)).toBeNull();
    expect(gapOf('soon')).toBeNull();
  });

  it('keeps the wish to open a note in Recall for that note only, once', () => {
    expectRecall('A');
    expect(takeRecall('B')).toBe(false);
    expect(takeRecall('A')).toBe(true);
    expect(takeRecall('A')).toBe(false);
  });
});
