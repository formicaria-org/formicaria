// A day with several notes reads its times at a glance (the owner, 2026-12-15): each row leads with
// its time in a column of its own, and every time carries its zone.
import { render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import Agenda from './Agenda.svelte';
import { setAppZone } from '../lib/appTime';
import type { ObjectMeta } from '../lib/types';

const card = (id: string, start: string | null, due: string): ObjectMeta =>
  ({ id, vault: '', title: id, tags: [], start, due, props: {} }) as unknown as ObjectMeta;

afterEach(() => setAppZone(null));

describe('Agenda list — the time and its zone', () => {
  it('shows a timed row’s time and zone in its own column, and the date without the time', () => {
    setAppZone('Europe/Berlin');
    render(Agenda, {
      cards: [
        card('standup', '2099-07-16T09:00', '2099-07-16T09:15'),
        card('report', null, '2099-07-16T17:00'),
        card('trip', '2099-07-14T08:00', '2099-07-16T20:00'),
        card('rent', null, '2099-07-16'),
      ],
      onopen: () => {},
    } as never);
    const row = (t: string) => screen.getByText(t).closest('button')!;
    const clock = (t: string) => row(t).querySelector('.clock')!.textContent!.replace(/\s+/g, ' ');
    expect(clock('standup').trim()).toBe('09:00–09:15 GMT+2');
    expect(clock('report').trim()).toBe('17:00 GMT+2');
    // Across days the row reads its due time, not a window that never happens on one day.
    expect(clock('trip').trim()).toBe('20:00 GMT+2');
    // All day: the column stays, empty — no zone for a day.
    expect(clock('rent').trim()).toBe('');
    expect(row('report').querySelector('.date')!.textContent).toBe('16 Jul');
  });
});
