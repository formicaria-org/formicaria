// **The one bar** (`decisions.md` 2026-11-17, *one frame*; the phone app's frame): ≡ (options), the
// tabs, + (suggesting the features). A tab is one feature, note or page; its line's chooser moves *this*
// tab; a tab dragged into the screen tiles with the one in front; the bar can sit at the top.
import { render, screen, fireEvent, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App.svelte';
import * as mock from './lib/mock';
import { useTabBar } from './lib/shell.svelte';

const store = new Map<string, string>();
beforeEach(() => {
  mock.reset();
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  });
  useTabBar(true);
});
afterEach(() => {
  useTabBar(null);
  vi.unstubAllGlobals();
});

const tabs = () => within(screen.getByRole('list', { name: 'open tabs' }));
const tabNames = () =>
  [...screen.getByRole('list', { name: 'open tabs' }).querySelectorAll('.pick')].map((b) =>
    b.textContent?.trim(),
  );

/** **The Food journal has drawn**, so its lazily loaded screen (and the charts it imports) is not
 *  still loading when the test ends: Vitest fails the run when a module loads after its environment
 *  is torn down (`known-issues.md`, *Vitest closing a worker*; seen here on 2026-11-25). */
const trackerDrawn = () =>
  waitFor(() => expect(document.querySelector('.tracker')).toBeTruthy(), { timeout: 10000 });

it('one bar: options, the tabs, and +; none of the old bar', async () => {
  render(App);
  expect(await screen.findByRole('button', { name: "formicaria's options" })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'new tab' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'open a view' })).toBeNull();
  expect(document.querySelector('.topbar')).toBeNull();
  expect(tabNames().length).toBeGreaterThan(0);
});

it('+ suggests the features; one chosen opens in a new tab, and + on it again goes to that tab', async () => {
  render(App);
  await screen.findByRole('button', { name: 'new tab' });
  const before = tabNames().length;
  await fireEvent.click(screen.getByRole('button', { name: 'new tab' }));
  const sheet = await screen.findByRole('dialog', { name: 'new tab' });
  await fireEvent.click(within(sheet).getByRole('button', { name: 'Food journal' }));
  await waitFor(() => expect(tabNames().length).toBe(before + 1));
  await trackerDrawn();
  // No line over the tab: a feature's views are its own (the owner: it repeated them).
  expect(screen.queryByRole('button', { name: 'switch this tab to another feature' })).toBeNull();
  // + on a feature already open: that tab, not a second one.
  await fireEvent.click(tabs().getAllByRole('button')[0]);
  await fireEvent.click(screen.getByRole('button', { name: 'new tab' }));
  await fireEvent.click(
    within(await screen.findByRole('dialog', { name: 'new tab' })).getByRole('button', {
      name: 'Food journal',
    }),
  );
  await waitFor(() => expect(tabNames().length).toBe(before + 1));
  // × closes the tab in front.
  const front = screen
    .getByRole('list', { name: 'open tabs' })
    .querySelector('.tab.on .pick')!
    .textContent!.trim();
  await fireEvent.click(tabs().getByRole('button', { name: `close ${front}` }));
  await waitFor(() => expect(tabNames().length).toBe(before));
});

it('a new note left empty closes when it is left; one with words stays', async () => {
  render(App);
  await screen.findByRole('button', { name: 'new tab' });
  const before = tabNames().length;
  await fireEvent.click(screen.getByRole('button', { name: 'new tab' }));
  await fireEvent.click(
    within(await screen.findByRole('dialog', { name: 'new tab' })).getByRole('button', {
      name: 'New note',
    }),
  );
  await waitFor(() => expect(tabNames().length).toBe(before + 1));
  // Leave it, empty: it goes.
  await fireEvent.click(tabs().getAllByRole('button')[0]);
  await waitFor(() => expect(tabNames().length).toBe(before));
});

it('a tab dragged into the screen shows with the one in front', async () => {
  render(App);
  await screen.findByRole('button', { name: 'new tab' });
  await fireEvent.click(screen.getByRole('button', { name: 'new tab' }));
  await fireEvent.click(
    within(await screen.findByRole('dialog', { name: 'new tab' })).getByRole('button', {
      name: 'Food journal',
    }),
  );
  await waitFor(() => expect(tabNames().length).toBeGreaterThan(1));
  await trackerDrawn();
  const other = screen
    .getByRole('list', { name: 'open tabs' })
    .querySelector('.tab:not(.on)') as HTMLElement;
  await fireEvent.pointerDown(other, { clientY: 600 });
  await fireEvent.pointerMove(other, { clientY: 500 });
  await fireEvent.pointerUp(other, { clientY: 500 });
  await waitFor(() =>
    expect(document.querySelector('.app')!.classList.contains('paired')).toBe(true),
  );
});

it('≡ holds the options; the place of the bar is in Settings → Appearance', async () => {
  render(App);
  await fireEvent.click(await screen.findByRole('button', { name: "formicaria's options" }));
  expect(screen.queryByRole('menuitem', { name: /This bar at the/ })).toBeNull();
  await fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }));
  await fireEvent.click(
    await screen.findByRole('button', { name: 'Move it to the top' }, { timeout: 4000 }),
  );
  await waitFor(() =>
    expect(document.querySelector('.app')!.classList.contains('bar-top')).toBe(true),
  );
  expect(store.get('fm-bar')).toBe('top');
});

it('a web page in front can be saved whole, from ≡', async () => {
  const g = globalThis as Record<string, unknown>;
  g.__fmPage = {
    show: () => {},
    hide: () => {},
    close: () => {},
    back: () => {},
    bring: () => {},
    html: (id: string) =>
      window.dispatchEvent(
        new CustomEvent('fm-page-html', {
          detail: {
            id,
            url: 'https://example.org/news/ants',
            title: 'Ants march on',
            html:
              '<html><head><title>Ants march on</title></head><body><article><h1>Ants march on</h1>' +
              '<p>Leafcutter ants carry leaves home along long trails every night, and grow fungus on them.</p>' +
              '<p>Scientists counted the trails for a whole year and found them busier in spring.</p></article></body></html>',
          },
        }),
      ),
  };
  try {
    render(App);
    window.dispatchEvent(
      new CustomEvent('fm-page-open', { detail: { url: 'https://example.org/news/ants' } }),
    );
    await waitFor(() => expect(tabNames().some((n) => /example\.org/.test(n ?? ''))).toBe(true));
    // On the page's own row (2026-11-29), not in ≡.
    await fireEvent.click(screen.getByRole('button', { name: "this page's options" }));
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Save this page' }));
    expect(await screen.findByText(/Saved “Ants march on” in your notes/)).toBeTruthy();
  } finally {
    delete g.__fmPage;
  }
});

it('the page row’s ⋮ → This site’s privacy opens the switches for the page in front; ≡ has no Privacy', async () => {
  const g = globalThis as Record<string, unknown>;
  g.__fmPage = { show: () => {}, hide: () => {}, close: () => {}, privacy: () => {} };
  try {
    render(App);
    window.dispatchEvent(
      new CustomEvent('fm-page-open', { detail: { url: 'https://news.example/story' } }),
    );
    await waitFor(() => expect(tabNames().some((n) => /news\.example/.test(n ?? ''))).toBe(true));
    await fireEvent.click(screen.getByRole('button', { name: "formicaria's options" }));
    // ≡ is lean (2026-11-29): Privacy is in Settings, and the page's are on its row.
    for (const gone of ['Privacy', '🔥 Forget web data', 'Save this page', 'Save media'])
      expect(screen.queryByRole('menuitem', { name: gone })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: "formicaria's options" }));
    await fireEvent.click(screen.getByRole('button', { name: "this page's options" }));
    await fireEvent.click(screen.getByRole('menuitem', { name: 'This site’s privacy' }));
    const sheet = await screen.findByRole('dialog', { name: 'privacy' });
    expect(within(sheet).getByText('news.example')).toBeTruthy();
    expect(within(sheet).getByRole('switch', { name: 'Block trackers' })).toBeTruthy();
  } finally {
    delete g.__fmPage;
  }
});

it('🔥 on the page row asks first, then closes every web tab and keeps the rest (2026-11-29)', async () => {
  const g = globalThis as Record<string, unknown>;
  const closed: string[] = [];
  g.__fmPage = {
    show: () => {},
    hide: () => {},
    close: (id: string) => closed.push(id),
    privacy: () => {},
  };
  try {
    render(App);
    for (const url of ['https://news.example/story', 'https://shop.example/cart'])
      window.dispatchEvent(new CustomEvent('fm-page-open', { detail: { url } }));
    await waitFor(() => expect(tabNames().filter((n) => /\.example/.test(n ?? '')).length).toBe(2));
    // Each page tab has its own row (one is out of sight); either asks the same.
    await fireEvent.click(screen.getAllByRole('button', { name: 'forget web data' })[0]);
    const sheet = await screen.findByRole('dialog', { name: 'privacy' });
    expect(within(sheet).getByRole('heading', { name: 'Forget web data' })).toBeTruthy();
    // Only the question: the switches stay in Settings.
    expect(within(sheet).queryByRole('switch', { name: 'Block trackers' })).toBeNull();
    await fireEvent.click(within(sheet).getByRole('button', { name: 'Forget them' }));
    await waitFor(() => expect(closed.length).toBe(2));
    expect(tabNames().some((n) => /\.example/.test(n ?? ''))).toBe(false);
    // What is not the web stays (with nothing else open, the board the app always has).
    expect(tabNames().length).toBeGreaterThan(0);
    expect(screen.queryByRole('dialog', { name: 'privacy' })).toBeNull();
    expect(await screen.findByText('Web data forgotten, and the web’s tabs closed.')).toBeTruthy();
    expect(((await mock.handle('privacy', {})) as { fired: number }).fired).toBe(1);
  } finally {
    delete g.__fmPage;
  }
});

it('≡ → Save media lists the page’s embedded video and what it fetched', async () => {
  const g = globalThis as Record<string, unknown>;
  g.__fmPage = {
    show: () => {},
    hide: () => {},
    close: () => {},
    html: (id: string) =>
      window.dispatchEvent(
        new CustomEvent('fm-page-html', {
          detail: {
            id,
            url: 'https://news.example/ants',
            title: 'Ants march on',
            html: '<html><head><title>Ants march on</title></head><body><iframe title="Leafcutters" src="https://www.youtube.com/embed/AbCdEf12345"></iframe></body></html>',
            seen: ['https://cdn.example/pod/ep1.mp3'],
          },
        }),
      ),
  };
  try {
    render(App);
    window.dispatchEvent(
      new CustomEvent('fm-page-open', { detail: { url: 'https://news.example/ants' } }),
    );
    await waitFor(() => expect(tabNames().some((n) => /news\.example/.test(n ?? ''))).toBe(true));
    await fireEvent.click(screen.getByRole('button', { name: "this page's options" }));
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Save media' }));
    const sheet = await screen.findByRole('dialog', { name: 'save media' });
    expect(within(sheet).getByRole('radio', { name: 'YouTube video: Leafcutters' })).toBeTruthy();
    expect(within(sheet).getByRole('radio', { name: 'Audio: ep1.mp3' })).toBeTruthy();
  } finally {
    delete g.__fmPage;
  }
});

it('a page has its address row: a new address or a search goes in this page', async () => {
  const went: [string, string][] = [];
  const g = globalThis as Record<string, unknown>;
  g.__fmPage = {
    show: () => {},
    hide: () => {},
    close: () => {},
    go: (id: string, url: string) => went.push([id, url]),
    reload: () => {},
  };
  try {
    render(App);
    window.dispatchEvent(
      new CustomEvent('fm-page-open', { detail: { url: 'https://news.example/ants' } }),
    );
    await fireEvent.click(await screen.findByRole('button', { name: "this page's address" }));
    const field = screen.getByRole('searchbox', { name: 'a web address or a search' });
    expect((field as HTMLInputElement).value).toBe('https://news.example/ants');
    await fireEvent.input(field, { target: { value: 'leafcutter ants' } });
    await fireEvent.submit(field.closest('form')!);
    expect(went[0][1]).toBe('https://duckduckgo.com/?q=leafcutter%20ants');
  } finally {
    delete g.__fmPage;
  }
});

it('Back with nowhere further in a page opened from a link closes it, back to its page', async () => {
  const closed: string[] = [];
  const g = globalThis as Record<string, unknown>;
  g.__fmPage = { show: () => {}, hide: () => {}, close: (id: string) => closed.push(id) };
  try {
    render(App);
    window.dispatchEvent(
      new CustomEvent('fm-page-open', { detail: { url: 'https://news.example/ants' } }),
    );
    await waitFor(() => expect(tabNames().some((n) => /news\.example/.test(n ?? ''))).toBe(true));
    window.dispatchEvent(
      new CustomEvent('fm-page-open', { detail: { url: 'https://other.example/linked' } }),
    );
    await waitFor(() => expect(tabNames().some((n) => /other\.example/.test(n ?? ''))).toBe(true));
    const front = () =>
      screen.getByRole('list', { name: 'open tabs' }).querySelector('.tab.on .pick')!.textContent!;
    expect(front()).toMatch(/other\.example/);
    // The linked page, as the workspace keeps it: Back from it, with nowhere further in it.
    await waitFor(() => expect(store.get('fm-workspace')).toContain('other.example'));
    const ws = JSON.parse(store.get('fm-workspace')!) as { panes: { id: string; url?: string }[] };
    const linked = ws.panes.find((p) => p.url === 'https://other.example/linked')!.id;
    window.dispatchEvent(new CustomEvent('fm-page-back', { detail: { id: linked } }));
    await waitFor(() => expect(front()).toMatch(/news\.example/));
    expect(tabNames().some((n) => /other\.example/.test(n ?? ''))).toBe(false);
    expect(closed).toEqual([linked]);
  } finally {
    delete g.__fmPage;
  }
});

it('the only tab can be closed too', async () => {
  render(App);
  await screen.findByRole('button', { name: 'new tab' });
  while (tabNames().length > 1) {
    const front = screen
      .getByRole('list', { name: 'open tabs' })
      .querySelector('.tab.on .pick')!
      .textContent!.trim();
    await fireEvent.click(tabs().getByRole('button', { name: `close ${front}` }));
  }
  const last = tabNames()[0];
  expect(tabs().getByRole('button', { name: `close ${last}` })).toBeTruthy();
});

it('a saved page’s copy opens in a page tab on the phone', async () => {
  const shown: string[] = [];
  const g = globalThis as Record<string, unknown>;
  g.__fmPage = {
    show: (_id: string, url: string) => shown.push(url),
    hide: () => {},
    close: () => {},
  };
  try {
    render(App);
    await screen.findByRole('button', { name: 'new tab' });
    const a = document.createElement('a');
    a.className = 'asset-link';
    a.dataset.ref = `asset:sha256-${'c'.repeat(64)}`;
    a.href = `data:text/html,${encodeURIComponent('<!doctype html><html><title>Ants</title></html>')}`;
    a.textContent = 'A copy of the page as it was saved';
    document.body.append(a);
    await fireEvent.click(a);
    await waitFor(() =>
      expect(tabNames().some((n) => /A copy of the page as it was saved/.test(n ?? ''))).toBe(true),
    );
    a.remove();
  } finally {
    delete g.__fmPage;
  }
});

it('⤓ appears on the page row only once the page has fetched media, and asks for its media (2026-11-29)', async () => {
  const g = globalThis as Record<string, unknown>;
  const asked: string[] = [];
  g.__fmPage = {
    show: () => {},
    hide: () => {},
    close: () => {},
    privacy: () => {},
    html: (id: string) => asked.push(id),
  };
  try {
    render(App);
    window.dispatchEvent(
      new CustomEvent('fm-page-open', { detail: { url: 'https://videos.example/watch' } }),
    );
    await waitFor(() => expect(tabNames().some((n) => /videos\.example/.test(n ?? ''))).toBe(true));
    expect(screen.queryByRole('button', { name: 'save media from this page' })).toBeNull();
    // The page's id, as the shell knows it: the workspace the app keeps.
    const id = await waitFor(() => {
      const w = JSON.parse(localStorage.getItem('fm-workspace') ?? '{}') as {
        panes?: { id: string; kind: string }[];
      };
      const p = w.panes?.find((x) => x.kind === 'page');
      expect(p).toBeTruthy();
      return p!.id;
    });
    window.dispatchEvent(new CustomEvent('fm-page', { detail: { id, media: true } }));
    const save = await screen.findByRole('button', { name: 'save media from this page' });
    await fireEvent.click(save);
    expect(asked.length).toBe(1);
    // A new page in the tab, with no media yet: ⤓ goes.
    window.dispatchEvent(new CustomEvent('fm-page', { detail: { id, media: false } }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'save media from this page' })).toBeNull(),
    );
  } finally {
    delete g.__fmPage;
  }
});
