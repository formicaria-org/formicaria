<script lang="ts">
  // **The shell** (P2b; `decisions.md` 2026-11-22, evening; `unifying-home-research-2026-11-22.md`
  // §9.2, §10). One interface on every page of formicaria's browser: the rail (where you go), the
  // page it chose (a section's views, Home, Today, Settings…), and the item beside it on a wide
  // screen. Moving between places stays in the tab: the address changes (Back works) and the page is
  // drawn again, with no reload. The page itself is `Feature.svelte`, unchanged in what it does.
  import { foldRail, isFoldKey } from '../lib/railFold.svelte';
  import { onMount, tick, untrack } from 'svelte';
  import Feature from './Feature.svelte';
  import Rail from './Rail.svelte';
  import PlayerBar from '../lib/music/PlayerBar.svelte';
  import * as undo from '../lib/undo.svelte';
  import * as nav from '../lib/nav.svelte';
  import UndoDelete from './UndoDelete.svelte';
  import ReminderBanner from '../lib/ReminderBanner.svelte';
  import ManualPanel from '../lib/ManualPanel.svelte';
  import { backUpInOneTab } from './backupLoop';
  import { sync as syncReminders } from '../lib/reminders.svelte';
  import { unsentLabel } from '../lib/autoBackup';
  import ShareSheet from '../lib/ShareSheet.svelte';
  import { piecesMarkdown, type Piece } from '../lib/piece';
  import Pane from '../lib/Pane.svelte';
  import { newPane, type Pane as PaneT } from '../lib/panes';
  import * as ipc from '../lib/ipc';
  import type { Section } from '../lib/types';
  import { asksAddress, openFind } from '../lib/features';
  import { inSide } from '../lib/side';
  import { askToOpen } from '../lib/trackers.svelte';
  import { changesArrived } from '../lib/keepLevel.svelte';
  import { keepItem, keepPlace, keptItem } from '../lib/keepPlace';

  let path = $state(location.pathname);
  /** **The page on screen, and the one coming** (2026-12-01; the owner: a step between views showed
   *  "Loading…" first, *"like a glitch before showing the actual view"*). The next page is drawn
   *  behind the current one, unseen but already able to take focus, and takes its place once its
   *  reads have come back (`ipc.whenSettled`), at most half a second later — then, if it is still
   *  waiting, it shows its own wait. One page object each, kept by `n`, so the one prepared is the
   *  one shown. */
  type Layer = { n: number; path: string; back: boolean };
  /** **Loaded again, stepped back to, or a note: where it was left** (`lib/keepPlace.ts`). A page
   *  chosen anew opens at its start. */
  let back = true;
  const returns = (p: string) => back || p.startsWith('/f/note/');
  let layers = $state<Layer[]>([{ n: 0, path: location.pathname, back: true }]);
  let made = 0;
  async function arrive(p: string) {
    const here = layers[0];
    if (here.path === p) {
      layers = [here];
      return;
    }
    const next = { n: ++made, path: p, back: returns(p) };
    layers = [here, next];
    await tick();
    await ipc.whenSettled(500);
    if (layers[1]?.n === next.n) layers = [layers[1]];
  }
  $effect(() => {
    const p = path;
    untrack(() => void arrive(p));
  });
  /** A note open beside the page (a wide screen), or none. */
  const beside = keptItem(location.pathname);
  let item = $state<PaneT | null>(beside ? newPane('note', { noteId: beside }) : null);
  $effect(() => keepItem(path, item?.noteId ?? null));
  let wide = $state(true);
  /** The panel beside the web's tabs (`lib/side.ts`): one thing at a time, however wide it is. */
  const side = inSide();
  /// The backup loop's word on vaults not leaving this device (for the rail's sync area).
  let unsent = $state('');
  let backupNote = $state('');
  /// **⋯ → Bring into another note…** (the parity list: it did nothing on the computer's pages): the
  /// passage waits here while a note is chosen, then goes in through `put`, open or not.
  let bringing = $state<Piece[] | null>(null);
  async function placeBrought(noteId: string | null) {
    const pieces = bringing ?? [];
    bringing = null;
    if (!pieces.length) return;
    try {
      const to: ipc.PutTo = noteId ? { note: noteId } : { new: { title: '' } };
      const r = await ipc.put(to, piecesMarkdown(pieces));
      openItem(r.id);
    } catch (e) {
      backupNote = `It could not be brought in: ${String(e)}`;
    }
  }

  /** Go somewhere inside formicaria's pages without leaving the tab; anything else as a link. */
  function go(url: string) {
    // **Home pressed on Home** goes to today's entry (Home, 2026-11-23; `HomeView` listens).
    if (url === '/f/home' && location.pathname === '/f/home' && !item) {
      dispatchEvent(new CustomEvent('fm-home-again'));
      return;
    }
    if (url.startsWith('/f/') && url !== location.pathname) {
      back = false;
      history.pushState(null, '', url);
      path = location.pathname;
      item = null;
    } else if (!url.startsWith('/f/')) {
      location.assign(url);
    }
  }
  /** No movement when the system asks for reduced motion. */
  const reduced = () =>
    typeof matchMedia !== 'undefined' && !!matchMedia('(prefers-reduced-motion: reduce)')?.matches;
  /** **The note beside is as wide as you make it** (2026-12-18; the older frame's windows could be sized,
   *  and this one, since 0.61.0, could not): drag its edge, or the arrow keys on it; double-click gives
   *  the first width back. Kept on this device. The style sheet holds it within the window. */
  const WIDTH = 'fm-item-width';
  const NARROWEST = 320;
  let itemWidth = $state(keptWidth());
  let asideEl = $state<HTMLElement | undefined>(undefined);
  function keptWidth(): number | null {
    try {
      return Number(localStorage.getItem(WIDTH)) || null;
    } catch {
      return null;
    }
  }
  function keepWidth(w: number | null) {
    itemWidth = w;
    try {
      if (w) localStorage.setItem(WIDTH, String(w));
      else localStorage.removeItem(WIDTH);
    } catch {
      /* this device keeps no choice: sized for now */
    }
  }
  function dragEdge(e: PointerEvent) {
    const edge = e.currentTarget as HTMLElement;
    const right = asideEl?.getBoundingClientRect().right;
    if (e.button || right === undefined) return;
    e.preventDefault();
    edge.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) =>
      (itemWidth = Math.round(Math.max(NARROWEST, right - m.clientX)));
    const end = () => {
      edge.removeEventListener('pointermove', move);
      edge.removeEventListener('lostpointercapture', end);
      // What it came to within the window, so the next drag starts from what is seen.
      if (itemWidth) keepWidth(Math.round(asideEl?.getBoundingClientRect().width || itemWidth));
    };
    edge.addEventListener('pointermove', move);
    edge.addEventListener('lostpointercapture', end);
  }
  function keyEdge(e: KeyboardEvent) {
    const by = { ArrowLeft: 24, ArrowRight: -24 }[e.key];
    if (!by) return;
    e.preventDefault();
    const now = asideEl?.getBoundingClientRect().width || itemWidth || NARROWEST;
    keepWidth(Math.round(Math.max(NARROWEST, now + by)));
  }
  /** **Closing the note beside slides it away**, then it is gone; at once when motion is to be
   *  reduced (2026-11-23, *a seamless transition*). */
  let closing = $state(false);
  function closeItem() {
    // At once when motion is to be reduced, or when nobody sees the page move (a browser pauses
    // the animations of a page it does not show, and slows its timers).
    if (reduced() || document.visibilityState !== 'visible') {
      item = null;
      return;
    }
    closing = true;
    // Gone even if the slide never ends: just after its own length (0.16 s).
    setTimeout(() => {
      if (closing) {
        item = null;
        closing = false;
      }
    }, 220);
  }
  /** A note: beside the page where there is room, else in its place. */
  function openItem(id: string) {
    if (wide) item = newPane('note', { noteId: id });
    else go(`/f/note/${id}`);
  }
  /** **A recipe's note leads to its counts in Food** (2026-10-18; the older frame's, lost with it on
   *  the computer until 2026-12-18): the food view opens its sheet on that recipe. */
  async function recipeInFood(word: string) {
    const views = await ipc.listViews().catch(() => []);
    if (!views.some((v) => v.group === 'Food')) {
      backupNote = 'The food views are switched off on this device — Settings, Food & reminders.';
      return;
    }
    askToOpen(`recipe/${word}`);
    go('/f/group/Food');
  }
  async function newIn(s: Section) {
    if (asksAddress(s)) return openFind();
    const props = (s.new?.props ?? {}) as Record<string, string | number>;
    const [made] = await ipc.createNotes([{ title: '', body: '', tags: [], start: '', props }]);
    if (made) openItem(made.id);
  }
  onMount(() => {
    const pop = (e: PopStateEvent) => {
      // **Back's copy of the stack hears every step** (2026-11-29, found by the menu guard). The menus
      // and the note's own entries on these pages go through `nav` (`nav.level`, `pushOwn`), which
      // pushes an entry per open menu and steps back when one closes; with nobody telling it where the
      // browser landed, its copy drifted, and a later close stepped back two entries: past the note,
      // onto the page before. The app (`App.svelte`) has always told it; these pages now do too.
      nav.popped(e.state);
      // A menu's or the editor's own entry taken back is not a move: the page, and the note beside
      // it, stay. Only a step to another address is.
      if (location.pathname === path) return;
      back = true;
      path = location.pathname;
      item = null;
    };
    const mq = matchMedia('(min-width: 1100px)');
    const size = () => (wide = mq.matches && !side);
    size();
    // Kept from when the window was wide: in a narrow one it would lie over the page it was beside.
    if (!wide) item = null;
    mq.addEventListener('change', size);
    addEventListener('popstate', pop);
    // **Redo** (the parity list): Ctrl+Shift+Z / ⌘⇧Z outside the text, as the older frame has it.
    const redo = (e: KeyboardEvent) => {
      // **Ctrl+\\ folds the rail away and back** (`lib/railFold.svelte.ts`, 2026-11-24).
      if (isFoldKey(e)) {
        e.preventDefault();
        foldRail();
        return;
      }
      // **Alt+Home goes Home** from any page (the browser's own home key; Home, 2026-11-23).
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'Home') {
        e.preventDefault();
        go('/f/home');
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.key.toLowerCase() !== 'z') return;
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.isContentEditable ||
          /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) ||
          t.closest?.('.cm-editor'))
      )
        return;
      e.preventDefault();
      void undo.redo();
    };
    addEventListener('keydown', redo);
    const bring = (e: Event) => {
      const p = (e as CustomEvent<Piece>).detail;
      if (p?.md) bringing = [...(bringing ?? []), p];
    };
    addEventListener('fm-bring-to-room', bring);
    // **A note open here takes what was written into it elsewhere** (2026-12-18): another tab, the panel,
    // Bring in, the assistant. Only a sync said so before, so an open note kept its old text, and the
    // first word typed after was refused as someone else's edit. A note's own saves change nothing
    // here (its version is already the one on disk). A tab behind asks once, when it is shown.
    let stale = false;
    let soon: ReturnType<typeof setTimeout> | undefined;
    const taken = () => {
      if (document.visibilityState === 'hidden') return void (stale = true);
      stale = false;
      clearTimeout(soon);
      soon = setTimeout(changesArrived, 300);
    };
    const stopTaking = ipc.listenChanges(taken);
    const shown = () => {
      if (stale && document.visibilityState === 'visible') {
        stale = false;
        changesArrived();
      }
    };
    document.addEventListener('visibilitychange', shown);
    // **The backup loop and the program's reminders, once for the whole tab** (`backupLoop.ts`).
    const stopBackup = backUpInOneTab({
      onUnsent: (u) => (unsent = unsentLabel(u)),
      whileLeading: () => {
        void syncReminders();
        return ipc.listenChanges(() => void syncReminders());
      },
      said: (vault, phase) => {
        if (phase === 'conflicts')
          backupNote = `Notes in “${vault}” came back with edits from another device in both versions: open them to merge.`;
      },
    });
    return () => {
      stopBackup();
      stopTaking();
      clearTimeout(soon);
      document.removeEventListener('visibilitychange', shown);
      removeEventListener('fm-bring-to-room', bring);
      removeEventListener('keydown', redo);
      removeEventListener('popstate', pop);
      mq.removeEventListener('change', size);
    };
  });
</script>

<div class="shell" class:with-item={!!item} class:side>
  <Rail {path} {go} onnew={(s) => void newIn(s)} onopen={openItem} {unsent} />
  <UndoDelete />
  <ReminderBanner />
  <ManualPanel />
  {#if bringing}
    <ShareSheet
      files={[]}
      texts={bringing.map((p) => ({ text: p.md, subject: p.source?.title ?? '' }))}
      refused={[]}
      openNoteId={item?.noteId ?? null}
      onchoose={(id) => void placeBrought(id)}
      onclose={() => (bringing = null)}
    />
  {/if}
  {#if backupNote}
    <p class="backup-note" role="status">
      {backupNote}
      <button type="button" aria-label="dismiss" onclick={() => (backupNote = '')}>✕</button>
    </p>
  {/if}
  <main class="page">
    {#each layers as l, i (l.n)}
      <div class="layer" class:coming={i > 0} use:keepPlace={{ key: l.path, back: l.back }}>
        <Feature path={l.path} {go} onitem={openItem} onopenrecipe={recipeInFood} />
      </div>
    {/each}
  </main>
  <!-- The player, outside the page: a song keeps playing while you move between places (the
       parity list: it was the older frame's only). -->
  <div class="player"><PlayerBar onopen={openItem} /></div>
  {#if item}
    <!-- A separator that can be moved is a control (ARIA's window splitter). -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class="item-edge"
      role="separator"
      tabindex="0"
      aria-orientation="vertical"
      aria-label="width of the note beside"
      aria-valuenow={itemWidth ?? undefined}
      title="Drag to size the note; double-click for its first width"
      onpointerdown={dragEdge}
      onkeydown={keyEdge}
      ondblclick={() => keepWidth(null)}
    ></div>
    <aside
      class="item"
      bind:this={asideEl}
      style:flex-basis={itemWidth ? `${itemWidth}px` : null}
      aria-label="the note beside"
      class:closing
      onanimationend={(e) =>
        e.animationName.endsWith('item-out') && ((item = null), (closing = false))}
    >
      <!-- **Its own two controls** (2026-11-23; the owner: a way to "close" it and use the full
           screen). The note beside had no header, so nothing on it closed it. -->
      <div class="item-bar">
        <button
          type="button"
          class="item-btn"
          title="Use the full screen for this note"
          onclick={() => item?.noteId && go(`/f/note/${item.noteId}`)}>⤢ Full screen</button
        >
        <button
          type="button"
          class="item-btn"
          aria-label="close the note beside"
          title="Close"
          onclick={closeItem}>✕</button
        >
      </div>
      {#key item.noteId}
        <div class="item-page" use:keepPlace={{ key: `beside ${item.noteId}`, back: true }}>
          <Pane
            pane={item}
            index={1}
            cols={1}
            feed={undefined}
            statuses={[]}
            shown={() => true}
            focused={true}
            startEditing={false}
            vaults={[]}
            onopen={openItem}
            onresolve={async () => {}}
            onmove={() => {}}
            onstatus={() => {}}
            onnavigate={openItem}
            onopenrecipe={recipeInFood}
            onsaved={() => {}}
            onchange={(patch) => item && (item = { ...item, ...patch })}
            ontitle={() => {}}
            onreorder={() => {}}
            onresize={() => {}}
            onclose={() => (item = null)}
            onfocus={() => {}}
            headed={false}
          />
        </div>
      {/key}
    </aside>
  {/if}
</div>

<style>
  .shell {
    display: flex;
    height: 100dvh;
    overflow: hidden;
  }
  .page {
    flex: 1;
    min-width: 0;
    overflow: auto;
    position: relative;
  }
  .layer,
  .item-page {
    display: contents;
  }
  /* **What is open beside has the whole height** (2026-12-19): a board takes the height it is given, and
     given none it was a title over nothing. A note scrolls inside it, as on its own page. */
  .item-page > :global(*) {
    flex: 1 1 0;
    min-height: 0;
  }
  /* **The panel beside the pages holds the note and nothing else** (2026-12-18): no rail, even below
     the page where it is wide, and no ✕ of the note's beside the panel's own. */
  .shell.side > :global(.rail),
  .shell.side :global(.close-note) {
    display: none;
  }
  /* The page coming: drawn and laid out, unseen, untouchable by the pointer, under the one shown. */
  .layer.coming {
    display: block;
    position: absolute;
    inset: 0;
    overflow: hidden;
    opacity: 0;
    pointer-events: none;
  }
  .backup-note {
    position: fixed;
    top: var(--space-2);
    left: 50%;
    translate: -50% 0;
    z-index: 60;
    margin: 0;
    padding: var(--space-2) var(--space-3);
    background: var(--warning-bg, #fff4d6);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-lg);
  }
  .player {
    position: fixed;
    left: 14.5rem;
    right: 0;
    bottom: 0;
    z-index: 40;
    pointer-events: none;
  }
  .player :global(*) {
    pointer-events: auto;
  }
  .item-edge {
    position: relative;
    z-index: 5;
    flex: 0 0 1px;
    background: var(--border);
    cursor: col-resize;
    touch-action: none;
  }
  /* Wide enough to take hold of, and a mark to see it by. */
  .item-edge::before {
    content: '';
    position: absolute;
    inset: 0 -5px;
  }
  .item-edge::after {
    content: '';
    position: absolute;
    top: calc(50% - 1rem);
    left: -2px;
    width: 5px;
    height: 2rem;
    border-radius: 3px;
    background: var(--text-muted);
  }
  .item-edge:hover,
  .item-edge:focus-visible,
  .item-edge:active {
    background: var(--accent);
    outline: none;
  }
  .item-edge:is(:hover, :focus-visible, :active)::after {
    background: var(--accent);
  }
  .item {
    flex: 0 0 min(40rem, 42vw);
    /* Never so wide that the page beside it is gone (the rail's width, and 20rem of the page). */
    max-width: max(20rem, calc(100vw - 34.5rem));
    background: var(--surface);
    overflow: auto;
    display: flex;
    flex-direction: column;
  }
  @media (prefers-reduced-motion: no-preference) {
    .item {
      animation: item-in 0.18s ease-out;
    }
    .item.closing {
      animation: item-out 0.16s ease-in forwards;
    }
  }
  @keyframes item-in {
    from {
      transform: translateX(24px);
      opacity: 0;
    }
  }
  @keyframes item-out {
    to {
      transform: translateX(24px);
      opacity: 0;
    }
  }
  .item-bar {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-1);
    padding: var(--space-1) var(--space-2);
    border-bottom: 1px solid var(--border);
    flex: none;
  }
  .item-btn {
    font: inherit;
    font-size: var(--text-sm);
    padding: 2px var(--space-2);
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-muted);
    cursor: pointer;
  }
  .item-btn:hover {
    border-color: var(--border);
    color: var(--text);
  }
</style>
