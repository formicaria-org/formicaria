// Which downloads formicaria's browser asks about (`ui/addon/src/downloads.ts`). A PDF saved with the
// download button of Firefox's own viewer arrives as a `blob:` address with no referrer; it must still
// be asked about, and kept from the tab's own web address.
import { describe, expect, it } from 'vitest';
import { isPdf, sourceOf } from '../../../addon/src/downloads';

const own = 'http://127.0.0.1:8765';
const paper = 'https://papers.example.org/pdf/2101.00001';

describe('which downloads are asked about', () => {
  it('a download from a web address is fetched from that address', () => {
    expect(
      sourceOf(
        {
          url: 'https://example.org/a.zip',
          filename: '/d/a.zip',
          referrer: 'https://example.org/',
        },
        undefined,
        own,
      ),
    ).toEqual({ url: 'https://example.org/a.zip', referrer: 'https://example.org/', pdf: false });
  });

  it('a PDF saved from the viewer is fetched from its tab, and checked to be a PDF', () => {
    const item = { url: 'blob:resource://pdf.js/1b2c', filename: '/d/2101.00001.pdf' };
    expect(sourceOf(item, `${paper}#page=3`, own)).toEqual({
      url: paper,
      referrer: paper,
      pdf: true,
    });
    expect(sourceOf({ ...item, filename: '/d/x', mime: 'application/pdf' }, paper, own)?.pdf).toBe(
      true,
    );
  });

  it('a PDF of the vault, saved from the viewer, is not kept again', () => {
    const item = { url: 'blob:resource://pdf.js/1b2c', filename: '/d/notes.pdf' };
    expect(sourceOf(item, `${own}/api/blob/sha256-ab`, own)).toBeNull();
  });

  it('what cannot be fetched again is left to the browser', () => {
    // A page's own blob that is not a PDF, a tab with no web address, a file: address.
    expect(
      sourceOf({ url: 'blob:https://example.org/9f', filename: '/d/a.csv' }, paper, own),
    ).toBeNull();
    expect(
      sourceOf({ url: 'blob:resource://pdf.js/1', filename: '/d/a.pdf' }, 'about:blank', own),
    ).toBeNull();
    expect(
      sourceOf({ url: 'blob:resource://pdf.js/1', filename: '/d/a.pdf' }, undefined, own),
    ).toBeNull();
    expect(
      sourceOf({ url: 'file:///home/user/a.pdf', filename: '/d/a.pdf' }, paper, own),
    ).toBeNull();
  });
});

describe('a PDF is told by its header', () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  it('with the header at the start, or a little after it', () => {
    expect(isPdf(enc('%PDF-1.5\n…'))).toBe(true);
    expect(isPdf(enc(`${' '.repeat(100)}%PDF-1.7`))).toBe(true);
  });
  it('not a page that answered in its place', () => {
    expect(isPdf(enc('<!doctype html><title>Sign in</title>'))).toBe(false);
  });
});
