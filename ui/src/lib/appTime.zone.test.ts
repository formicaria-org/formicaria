// Every time the agenda shows carries the zone it is on (2026-12-15): the app clock's offset on the
// time's own day, not today's — so a date past a change of summer time reads with the offset it
// will have. Zones here are neutral examples.
import { afterEach, describe, expect, it } from 'vitest';
import { offsetText, setAppZone, stampOffset, timeZoneOf } from './appTime';

afterEach(() => setAppZone(null));

describe('the zone of a shown time', () => {
  it('reads the offset on the stamp’s own day, either side of a summer-time change', () => {
    setAppZone('Europe/Berlin');
    expect(stampOffset('2026-07-20T14:30')).toBe('GMT+2');
    expect(stampOffset('2026-12-20T14:30')).toBe('GMT+1');
    setAppZone('America/New_York');
    expect(stampOffset('2026-07-20T09:00')).toBe('GMT-4');
    expect(stampOffset('2026-12-20T09:00')).toBe('GMT-5');
  });

  it('reads a fixed-offset clock and a half-hour zone the same way', () => {
    setAppZone('+05:45');
    expect(stampOffset('2026-07-20T08:00')).toBe('GMT+5:45');
    setAppZone('Asia/Kolkata');
    expect(stampOffset('2026-07-20T08:00')).toBe('GMT+5:30');
    setAppZone('UTC');
    expect(stampOffset('2026-07-20T08:00')).toBe('GMT');
    expect(offsetText(-210)).toBe('GMT-3:30');
  });

  it('gives no zone to a day without a time, and prefers the due time to the start', () => {
    setAppZone('Europe/Berlin');
    expect(stampOffset('2026-07-20')).toBe('');
    expect(stampOffset(null)).toBe('');
    expect(timeZoneOf('2026-03-28T10:00', '2026-03-30T10:00')).toBe('GMT+2');
    expect(timeZoneOf('2026-03-28T10:00', '2026-03-30')).toBe('GMT+1');
    expect(timeZoneOf(null, '2026-03-30')).toBe('');
  });
});
