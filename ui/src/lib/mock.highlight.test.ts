// The mock's `highlight_pdf` answers as the server's does (`fm_app::study::highlight_pdf`): a line
// in a note made for the PDF, which `highlights` (and so `((`) then lists with the PDF as its place.
import { beforeEach, expect, it } from 'vitest';
import { handle, reset } from './mock';
import type { Highlight } from './types';

beforeEach(() => reset());

it('a PDF highlight is a line in its note, and (( lists it with the PDF as its place', async () => {
  const hex = 'ab'.repeat(32);
  const r = await handle<{ note: string; line: string; made: boolean }>('highlight_pdf', {
    reference: `/api/blob/asset%3Asha256-${hex}?kind=view`,
    text: 'ants farm  a fungus',
  });
  expect(r.made).toBe(true);
  expect(r.line).toContain('==ants farm a fungus==');
  const hs = await handle<Highlight[]>('highlights', { near: [], limit: 200 });
  const h = hs.find((x) => x.note === r.note)!;
  expect(h.text).toBe('ants farm a fungus');
  expect(h.place).toContain(`asset:sha256-${hex}`);
});
