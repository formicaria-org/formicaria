// A note edited lately comes up the Timeline to the day of that edit, said as *edited* (the owner,
// 2026-12-15: "in the timeline of notes, I want to see the most recently modified too").
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/svelte';
import Timeline from './Timeline.svelte';
import { setAppZone } from '../lib/appTime';
import type { ObjectMeta } from '../lib/types';

const note = (id: string, created: string, updated = created): ObjectMeta =>
  ({
    id,
    type: 'note',
    title: id,
    preview: null,
    status: null,
    due: null,
    start: null,
    hard: false,
    created,
    updated,
    tags: [],
    assets: [],
    vault: '',
  }) as unknown as ObjectMeta;

afterEach(() => {
  cleanup();
  setAppZone(null);
});

// As the `recent` query sends them: newest created first.
const cards = [
  note('fresh', '2026-07-20T09:00:00Z', '2026-07-20T09:00:30Z'),
  note('middle', '2026-07-15T09:00:00Z'),
  note('old one', '2026-07-01T09:00:00Z', '2026-07-21T12:00:00Z'),
];

describe('the Timeline puts what was written lately first', () => {
  for (const mode of ['feed', 'compact'] as const) {
    it(`moves an edited note to its edit's day, and says so (${mode})`, () => {
      setAppZone('UTC');
      const { container } = render(Timeline, { cards, onopen: () => {}, mode } as never);
      const days = [...container.querySelectorAll('section.day')];
      const titles = (d: Element) => [...d.querySelectorAll('.title')].map((t) => t.textContent);
      expect(days).toHaveLength(3);
      expect(titles(days[0])[0]).toContain('old one');
      expect(titles(days[1])[0]).toContain('fresh');
      expect(titles(days[2])[0]).toContain('middle');
      // Edited says so; a note saved seconds after it was made is not called edited.
      const text = container.textContent ?? '';
      expect(text.match(/edited/g)?.length).toBe(1);
    });
  }
});
