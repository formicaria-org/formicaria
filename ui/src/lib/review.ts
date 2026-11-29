// **When a note comes back for review** (`decisions.md` 2026-11-29). After Recall, the person says
// how it went — Again, Good or Easy — and the note gets its next day: `review: 2026-12-04` and
// `review_gap: 6` in its frontmatter, one undoable write. Home's *To review* lists the notes whose day
// has come (`reviews`). It is not `due`: nothing here is ever overdue.
//
// A simple schedule on purpose: first Again 1 day, Good 3, Easy 7; after that Again 1, Good twice the
// last gap, Easy three times, never more than a year. A better one (FSRS) can replace `next` later
// without changing a file: it reads and writes the same two properties.
//
// **`review_gap` is written as text and read back by parsing.** A value typed in the app is `Text`
// and a YAML integer `Int`, and the two sort apart (`papers-plan.md` §3.4), so the app only ever
// writes text here.

import { addDays } from './civil';

export type Grade = 'again' | 'good' | 'easy';

const FIRST: Record<Grade, number> = { again: 1, good: 3, easy: 7 };
const CAP = 365;

/** The gap a note carries, in days, or `null` when it has none (never reviewed). */
export function gapOf(v: unknown): number | null {
  const n = typeof v === 'number' ? v : parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Add `days` to a `YYYY-MM-DD` day: calendar days (`civil.ts`), no clock involved. */
export { addDays };

/** The next review: its day and the gap to write, from the last gap and how it went. */
export function next(
  gap: number | null,
  grade: Grade,
  today: string,
): { review: string; gap: number } {
  const g =
    gap === null
      ? FIRST[grade]
      : grade === 'again'
        ? 1
        : Math.min(CAP, Math.round(gap * (grade === 'good' ? 2 : 3)));
  return { review: addDays(today, g), gap: g };
}

/** The two properties to write, as text. */
export function reviewProps(gap: number | null, grade: Grade, today: string) {
  const n = next(gap, grade, today);
  return { review: n.review, review_gap: String(n.gap) };
}

// A note opened from Home's *To review* opens in Recall: the wish waits here, by note, for the pane
// that shows it (the same way a quote's words wait in `place.ts`).
const KEY = 'fm-recall';
export function expectRecall(id: string) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ id, at: Date.now() }));
  } catch {
    /* the note opens as usual */
  }
}
export function takeRecall(id: string): boolean {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as {
      id: string;
      at: number;
    } | null;
    if (!v || v.id !== id || Date.now() - v.at > 60_000) return false;
    sessionStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}
