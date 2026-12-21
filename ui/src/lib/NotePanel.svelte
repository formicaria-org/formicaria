<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { appToday, clockText, dayOfInstant } from './appTime';
  import { arrivals, leftNote, startingToEdit } from './keepLevel.svelte';
  import { SAVE_NOW } from './updater.svelte';
  import { fromNote, quoteOf } from './piece';
  import {
    inbox as bridgeInbox,
    appended as appendedText,
    replaced as replacedText,
    bridged,
    up as bridgeUp,
    toast,
  } from './web/bridge.svelte';
  import { calendarEvent, icsEvent } from './handoff';
  import {
    getNote,
    updateBody,
    deleteNote,
    discardIfBlank,
    copyNote,
    copyStatus,
    uncopyNote,
    resolveAsset as ipcResolveAsset,
    assetStatus,
    assetUrl,
    streamsBlobs,
    openExternal,
    ingestFile,
    search,
    highlights,
    recent,
    reply as ipcReply,
    thread as ipcThread,
    agentActivity as ipcAgentActivity,
    agentStatus,
    thisDevice,
    onlineAgents as ipcOnlineAgents,
    proposalFor as ipcProposalFor,
    discussions as ipcDiscussions,
    backlinks as ipcBacklinks,
    paperBibtex,
  } from './ipc';
  import {
    renderInto,
    type AssetFailure,
    type ResolvedAsset,
    type ResolvedNote,
    type ResolvedEmbed,
  } from './render';
  import { CALLOUT_TYPES, TEXT_TOKENS } from './render-vocab';
  import { openManual } from './manual.svelte';
  import { clickOutside } from './clickOutside';
  import { popup, type Box } from './popup';
  import { noteName } from './noteName';
  import {
    deleteUndoable,
    forgetCreated,
    record,
    recordTextEdit,
    setPropertiesUndoable,
    setPropertyUndoable,
  } from './undo.svelte';
  import { gapOf, reviewProps, takeRecall, type Grade } from './review';
  import {
    countShown,
    shownText,
    sourceRange,
    spans as highlightSpans,
    unwrap,
    wrap,
  } from './highlight';
  import {
    ARRIVAL_EVENT,
    expectArrival,
    findQuote,
    fragmentQuote,
    lineQuote,
    type Quote,
    parsePlace,
    showArrival,
    takeArrival,
  } from './place';
  import { parseStamp, toStamp } from './stamp';
  import LiveEditor from './editor/LiveEditor.svelte';
  import type { EditorHandle } from './editor/handle';
  import { KEYBOARD_EVENT, keyboardInset } from './keyboard';
  import { keepLine, keptLine } from './keepPlace';
  import { incoming } from './share.svelte';
  import * as nav from './nav.svelte';
  import {
    chord,
    describe as describeKey,
    IN_NOTE,
    load as loadKeys,
    matches,
    type Command,
  } from './keys';
  import { countOf, nthIndexOf, outsideDestination } from './locate';
  import { AGENT_COMMANDS, AGENT_DOMAIN, MYRME, withCommand } from './agentCommands';
  import { beatMs, POLL_BUSY_MS } from './pollBeat';
  import { startRecording, type Recording } from './record';
  import { DICTATION_SECS, hear } from './dictation';
  import { isRemote } from './remote';
  import { isPhone } from './platform';
  import { measureFor, fullWidth, setFullWidth } from './readingWidth.svelte';
  import { exportHtml, exportMarkdown, exportPdf } from './exportNote';
  import HistoryPanel from './HistoryPanel.svelte';
  import { onHome, pinToHome, unpinFromHome } from './home';
  import VaultBadge from './VaultBadge.svelte';
  import ManualLink from './ManualLink.svelte';
  import EditedBy from './EditedBy.svelte';
  import { lastEditFor } from './activity.svelte';
  import Whiteboard from './Whiteboard.svelte';
  import { mergeEdits } from './mergeEdits';
  import ProposalReview from './ProposalReview.svelte';
  import type { Highlight, NoteDetail, ObjectMeta, ThreadMessage } from './types';

  let {
    id,
    onclose,
    onsaved,
    ondiscarded,
    onnavigate,
    ontitle,
    ontogglewide,
    hidden = false,
    canWiden = false,
    wide = true,
    solo = true,
    statuses = [],
    vaults = [],
    startEditing = false,
    onopenrecipe,
  }: {
    id: string;
    onclose: () => void;
    onsaved?: () => void;
    /** This note was left blank and discarded (2026-10-27, *a blank note is not kept*). */
    ondiscarded?: (id: string) => void;
    /** The note's title as loaded or renamed, so the window it is in can be named after it. */
    ontitle?: (title: string | null) => void;
    /** A note chip in the read view was clicked — push it onto the trail. */
    onnavigate?: (id: string) => void;
    /** The full-screen toggle lives in this header but the state is the whole
     *  trail's, so App owns it. */
    ontogglewide?: () => void;
    /** This note's window is out of sight — switched away from, one at a time — which ends editing. */
    hidden?: boolean;
    /** Whether widening this note means anything: tiled only. One at a time, it already fills the window. */
    canWiden?: boolean;
    /** All vault names — the "Copy to" control offers the ones that aren't this note's. */
    vaults?: string[];
    wide?: boolean;
    /** The only pane in the trail. A solo wide pane fills the viewport (the
     *  reading default); once there are siblings, panes keep their column width
     *  so the trail stays visible. */
    solo?: boolean;
    /** Known status values, for the status field's datalist (data-driven). */
    statuses?: string[];
    /** Open a fresh note straight into edit mode (the "New note" flow). */
    startEditing?: boolean;
    /** This note is a recipe: open its ingredients and servings in the food view, by its word. */
    onopenrecipe?: (word: string) => void;
  } = $props();

  /// **A recipe is one note, reached from two places** (owner, 2026-10-18). Here it is the text —
  /// method, times, pictures; the food view is the better place for what is counted, so a recipe's
  /// note offers the way there, as the food view offers the way here.
  const recipeOf = $derived.by(() => {
    const word = note?.props?.recipe;
    const servings = note?.props?.servings;
    return typeof word === 'string' && word && typeof servings === 'number' && servings >= 1
      ? word
      : null;
  });

  let note = $state<NoteDetail | null>(null);
  let content = $state<HTMLElement | undefined>(undefined);
  let error = $state<string | null>(null);
  // Transient success line (e.g. after a drag-drop copy). Auto-clears.
  let notice = $state<string | null>(null);
  let editing = $state(false);
  /// **The properties are folded away while you write** (the owner, 2026-10-08): on a phone the form —
  /// status, dates, tags, title — took half the screen of every new note before a word was typed. It
  /// opens from the note's ＋ (*Details*) and folds again when editing ends. A board is the exception:
  /// it has no text to write, so *Details* is what editing a board means and shows them as before.
  let detailsOpen = $state(false);
  $effect(() => {
    if (!editing) detailsOpen = false;
  });

  // **Pure full-screen board.** A phone is small and Excalidraw's own floating tools already eat
  // into it, so a board can fill the *entire* viewport — nothing but the canvas, no note header, no
  // app chrome. Entering pushes a history state so the **phone's Back button** (which fires
  // `popstate`) leaves full screen instead of the app; a small floating ✕ is the on-screen twin.
  let boardFull = $state(false);
  // Excalidraw sizes to its container; nudge it after the size changes so the canvas fills the new box.
  async function nudgeResize() {
    await tick();
    window.dispatchEvent(new Event('resize'));
  }
  function enterBoardFull() {
    boardFull = true;
    nav.pushOwn({ boardFull: true });
    void nudgeResize();
  }
  // Both the Back button and the ✕ funnel through `history.back()`, so `popstate` is the single exit
  // path — no double-pop, no dangling history entry.
  function onPopState() {
    // Only when its own entry is no longer the one showing: a step back of the app's own above it
    // (a menu's entry taken back) is not the person leaving full screen.
    if (boardFull && !nav.holds('boardFull', true)) {
      boardFull = false;
      void nudgeResize();
      return;
    }
    // Back while editing: if the entry now showing is not this note's, its entry was the one popped.
    if (editHistory && !nav.holds('fmEditing', editToken)) {
      editHistory = false;
      if (editing) void toggleEdit();
    }
  }
  // Deleting is destructive + irreversible, so the button arms a confirm strip
  // (a second, deliberate click) rather than firing on the first press.
  let confirmingDelete = $state(false);

  // The note "options" window opened by the single `＋` beside the title — **everything a note offers**,
  // since 2026-09-11: Edit, Add media, Full screen, Copy, Delete, Close, and at its foot the vault and
  // who last edited. The header is the title and this button on every device. It is a *window* (a
  // card), not a dropdown; every action closes it, and it dismisses on outside-tap/Escape.
  let optionsOpen = $state(false);
  let exportOpen = $state(false);
  let historyOpen = $state(false);
  /** **Pin to Home** (Home, 2026-11-23): this note as a link in Home's watch row; once pinned the
   *  same item takes it off again. Asked when the options open, so it is right after an edit of
   *  Home made elsewhere. */
  let pinnedHome = $state(false);
  $effect(() => {
    if (optionsOpen && note) {
      const ref = `note:${note.id}`;
      void onHome(ref).then((on) => (pinnedHome = on));
    }
  });
  /// The ＋ that opens the options window, which is placed against it (`popup`).
  let optionsBtn = $state<HTMLButtonElement>();

  // Copying a note into another vault is sensitive: it writes into that vault's repo
  // (permanent in its git history). So the button opens a popover that states this plainly,
  // defaults to the most restrictive behaviour (prose only — links & files removed), and
  // every copy leaves an Undo that recedes it. `copyUndo` holds what the last copy created.
  let copyOpen = $state(false);
  let copyWithAssets = $state(false);
  // A target click arms a warning-coloured confirm when the copy is *sharper than plain prose*:
  // it carries the files (real bytes into another repo) and/or it replaces a copy already there.
  // `existing` tailors the warning; a plain, first-time prose copy skips the confirm entirely.
  let copyConfirm = $state<{ vault: string; existing: boolean } | null>(null);
  let copyUndo = $state<{ id: string; vault: string; blobs: string[]; replaced: number } | null>(
    null,
  );
  let copyUndoTimer: ReturnType<typeof setTimeout> | undefined;
  // The vaults this note can be copied to: every other one (never its own audience).
  const otherVaults = $derived(vaults.filter((v) => v && v !== note?.vault));
  let draft = $state('');
  let saved = $state(true);
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  // Editable property fields, initialized from the note when it loads. Each maps
  // to exactly what `apply_property` (via set_property) accepts: hard is a bool,
  // tags are comma separated. There is no type field — notes are
  // differentiated by tags, and `asset` is set only by ingest.
  //
  // start/due are split across two inputs because the model's time is OPTIONAL:
  // a single `datetime-local` would force a time on every deadline and make
  // "sometime Tuesday" unexpressible. The date holds the stamp; the time refines
  // it. `toStamp` recombines them into the single wire value.
  let pTitle = $state('');
  let pStatus = $state('');
  let pStart = $state('');
  let pStartTime = $state('');
  let pDue = $state('');
  let pDueTime = $state('');
  let pHard = $state(false);
  let pTags = $state('');
  let propTimers: Record<string, ReturnType<typeof setTimeout>> = {};

  // **Every other frontmatter key, shown and editable.** Until 2026-08-29 the panel offered six
  // fixed fields and nothing else, so any key a user (or an importer) added was written to the
  // file and then invisible in the app — correctable only in a text editor, which
  // `outstanding.md` §2.6b rules out.
  //
  // Structural keys are listed but NOT editable. They are how a note is hidden from every view
  // (`fm_app::thread`), and `apply_property` already refuses two of them for exactly this reason:
  // a value written here by hand would strand the note. `mime` is machine-set on ingest.
  const STRUCTURAL = ['thread_of', 'reply_to', 'proposes', 'targets', 'declined', 'mime', 'view'];
  let customDraft: Record<string, string> = $state({});
  let newPropKey = $state('');
  let newPropValue = $state('');

  // The custom properties to show: everything the note carries, sorted, plus any key being
  // edited right now, so a row cannot vanish under the cursor mid-edit.
  const customKeys = $derived(
    [...new Set([...Object.keys(note?.props ?? {}), ...Object.keys(customDraft)])].sort(),
  );
  // A property value as one editable line. A list joins with ", " — which is what
  // `apply_property` splits `assets`/`code` on, and what a user would type back.
  function propText(v: unknown): string {
    if (v === null || v === undefined) return '';
    if (Array.isArray(v)) return v.map((x) => String(x)).join(', ');
    return String(v);
  }
  function customValue(key: string): string {
    return customDraft[key] ?? propText(note?.props?.[key]);
  }
  function editCustom(key: string, value: string) {
    customDraft[key] = value;
    setPropDebounced(key, value);
  }
  async function addCustomProp() {
    const key = newPropKey.trim();
    if (!key) return;
    newPropKey = '';
    const value = newPropValue;
    newPropValue = '';
    customDraft[key] = value;
    await setProp(key, value);
  }

  // The body editor, for caret-based insertion (drag-drop + slash-menu).
  let editorEl = $state<EditorHandle | undefined>(undefined);
  let adding = $state(false);

  // Slash-menu (Notion-style `/` → insert a note or asset reference) state.
  type SlashState = {
    open: boolean;
    from: number;
    query: string;
    results: ObjectMeta[];
    active: number;
    // `//` opens the menu in embed mode — a tap inserts an inline embed instead of a chip link, so
    // embedding needs no Shift key (the phone has none handy). `/` stays link mode.
    embed: boolean;
    // `((` opens it on highlights instead of notes (`decisions.md` 2026-11-29): `marks` are the
    // ones that match what is typed, from `allMarks`, fetched once when `((` is typed.
    mode: 'notes' | 'highlights';
    marks: Highlight[];
  };
  let slash = $state<SlashState>({
    open: false,
    from: -1,
    query: '',
    results: [],
    active: 0,
    embed: false,
    mode: 'notes',
    marks: [],
  });
  /** Every highlight `((` can offer, fetched when `((` is typed and kept until the menu closes. */
  let allMarks = $state.raw<Highlight[] | null>(null);
  let marksAsked: Promise<Highlight[]> | null = null;
  const slashCount = () =>
    slash.mode === 'highlights' ? slash.marks.length : slash.results.length;
  let slashTimer: ReturnType<typeof setTimeout> | undefined;
  // The pane's root, so a global key (Ctrl+S) can tell whether *this* pane in the
  // trail is the one being typed in.
  let paneEl = $state<HTMLElement | undefined>(undefined);
  // **Escape closes the note's Options, wherever the focus is** (`ui-audit-2026-11-22.md`, S1): the
  // window's own handler heard Escape only with the focus inside it, which a click on ＋ does not
  // put there. Capture, so the editor (which also takes Escape) does not see this one.
  $effect(() => {
    if (!optionsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      optionsOpen = false;
      captureOpen = false;
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  });
  /// **How wide the text reads** (`readingWidth.svelte.ts`): the person's step, or this note's Full
  /// width. The measure counts the text alone; the column adds its padding on both sides.
  const readMax = $derived.by(() => {
    const m = measureFor(id);
    return m === 'none' ? 'none' : `calc(${m} + 2 * var(--space-5))`;
  });
  /// The pane's own width, for what may be wider than the text (a table, a block of code): it
  /// grows past the column up to the pane, never past it (`.read :global(table)`).
  let paneW = $state(0);
  $effect(() => {
    const el = paneEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => (paneW = el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  });

  // The **version** of the body this pane last saw — a hash, not the `updated` stamp — sent
  // back with every write so the server can refuse a save based on a body that has since
  // moved. Empty until the note loads, which is also the "don't check" signal: there is
  // nothing to lose before then.
  //
  // A hash rather than a timestamp because a stamp only catches writers that bump it, and
  // hand-editing a note in Vim does not.
  let base = $state('');

  // Object URLs minted for inline assets, revoked when the note changes or the
  // panel closes so the blobs don't leak.
  let assetUrls: string[] = [];
  function revokeAssets() {
    for (const u of assetUrls) URL.revokeObjectURL(u);
    assetUrls = [];
  }
  onDestroy(revokeAssets);

  // Give render.ts a URL + sniffed MIME so it can pick the right inline element
  // (image / PDF / video / audio). null (missing blob, or the browser/test mock)
  // → the inline "not available" placeholder; media absence is a warning, never a
  // broken pane.
  //
  // Against the real server this is just a path: the element streams from
  // `/api/blob/<ref>` and range-requests what it needs, so opening a note with a
  // 300 MB video costs no memory and seeking costs one range. The object-URL path
  // below survives only for the mock backend, which has no server to stream from —
  // and it is the one that used to hold every inline asset in memory twice.
  async function resolveAsset(ref: string): Promise<ResolvedAsset | AssetFailure | null> {
    try {
      const status = await assetStatus(ref);
      if (!status.has_blob) {
        // On screen, not in the console: an Android WebView logs nothing by default and some vendors' builds
        // suppress the rest, so a console line is invisible on the one device that matters.
        return { reason: `no bytes in vault "${note?.vault || 'default'}" for ${ref}` };
      }
      const mime = status.mime ?? '';
      // **A thumbnail to draw with, and the full blob behind it.** Only on the streaming
      // transport: the other path hands back object URLs it built from bytes it already holds, so
      // there is no second copy to point at and nothing to gain. `render.ts` uses `thumb` for
      // images alone and falls back to `url`, which is what makes this safe on a phone — nothing
      // there can generate a derivative, so most images have none.
      if (streamsBlobs()) return { url: assetUrl(ref), thumb: assetUrl(ref, 'thumb'), mime };
      const buf = await ipcResolveAsset(ref, 'full');
      if (!buf || buf.byteLength === 0) {
        return { reason: 'the vault has this blob but it read back empty' };
      }
      const url = URL.createObjectURL(new Blob([buf], mime ? { type: mime } : undefined));
      assetUrls.push(url);
      return { url, mime };
    } catch (e) {
      return { reason: e instanceof Error ? e.message : String(e) };
    }
  }

  // Load the note this pane points at, and **ignore a reply that arrives after the pane has
  // moved on** — the same `cancelled` guard `ProposalReview.svelte` already carries.
  //
  // It was safe to omit here only by accident. On Android every command went over a *synchronous*
  // JNI bridge, so a second `getNote` could not start until the first had finished and the race
  // was unreachable; on the desktop the panel is fast enough that nobody hit it. Making the
  // shell's commands `(async)` — which is what stops the phone freezing — makes replies
  // genuinely concurrent, and without this an older, slower `get` lands last and shows the wrong
  // note in the pane, with `draft`/`base` to match. `base` being wrong is the dangerous part: the
  // next autosave would carry another note's version.
  /// **The note to load, as a memo** — the same fix `noteId` below applies to `note?.id`, here for the
  /// prop. Read straight inside the effect, `id` subscribed it to whatever the parent built the prop
  /// from: `Pane` passes `pane.noteId`, so replacing the pane object — naming the window after the
  /// note (2026-09-11), or resizing it — re-ran the load for the *same* note. That cost a second `get`
  /// (caught by `App.phone.test.ts`'s budget) and would have thrown a note being edited back to the
  /// read view the moment its title was renamed. A derived notifies only when the id itself changes.
  const loadId = $derived(id);
  $effect(() => {
    const which = loadId;
    let cancelled = false;
    note = null;
    editing = false;
    boardFull = false; // opening a different note leaves any full-screen board
    revokeAssets();
    getNote(which)
      .then((n) => {
        if (cancelled) return;
        // Left while being written, and its tab loaded again since: back to the line it was at.
        readAt = n && !startEditing ? keptLine<Line>(n.id) : null;
        adopt(n);
        if (n && startEditing) editing = true; // "New note" opens straight in the editor
      })
      .catch((e) => {
        if (!cancelled) error = String(e);
      });
    return () => {
      cancelled = true;
      // **Leaving a note that was written in sends it soon** (`keepLevel.svelte.ts`), so the
      // other device has it before it is picked up.
      if (wroteIn !== null) leftNote(wroteIn);
      wroteIn = null;
      leaveIfBlank(which);
    };
  });

  /// **A note left as it came is not kept** (2026-10-27, `decisions.md#data`). Leaving a note — its
  /// window closed, or this pane moved on — with no text and nothing unsaved in the form asks the
  /// server to discard it, once any write still queued for it has landed. The server decides against
  /// the file (`Object::is_blank`), so a title or a tag saved a moment ago keeps the note; a failure
  /// keeps it too, which is the safe way to be wrong.
  function leaveIfBlank(which: string) {
    const held = note;
    if (!held || held.id !== which || draft.trim() || !holdsNothingUnsaved(held)) return;
    void bodyWrites
      .then(() => discardIfBlank(which))
      .then(({ discarded }) => {
        if (!discarded) return;
        forgetCreated(which);
        ondiscarded?.(which);
      })
      .catch(() => {});
  }

  /// What the property form shows for a note — one definition, so loading a note and checking
  /// whether the form holds unsaved edits can never disagree about it.
  function formOf(n: ObjectMeta) {
    const start = parseStamp(n.start);
    const due = parseStamp(n.due);
    return {
      pTitle: n.title ?? '',
      pStatus: n.status ?? '',
      pStart: start?.day ?? '',
      pStartTime: start?.time ?? '',
      pDue: due?.day ?? '',
      pDueTime: due?.time ?? '',
      pHard: n.hard,
      pTags: n.tags.join(', '),
    };
  }

  /** Bumped whenever the note comes fresh from the server; the read view redraws on it. */
  let loaded = 0;
  /// Show `n`: its text, the version the next save is checked against, and its form.
  function adopt(n: NoteDetail | null) {
    loaded++;
    note = n;
    draft = n?.body ?? '';
    base = n?.version ?? '';
    ontitle?.(n ? noteName(n) : null);
    if (n) ({ pTitle, pStatus, pStart, pStartTime, pDue, pDueTime, pHard, pTags } = formOf(n));
  }

  /// Nothing typed here that the file lacks — text or form. The one condition under which a note
  /// may be swapped for what arrived, because then there is nothing to lose.
  function holdsNothingUnsaved(n: NoteDetail): boolean {
    if (draft !== n.body) return false;
    const f = formOf(n);
    return (
      pTitle === f.pTitle &&
      pStatus === f.pStatus &&
      pStart === f.pStart &&
      pStartTime === f.pStartTime &&
      pDue === f.pDue &&
      pDueTime === f.pDueTime &&
      pHard === f.pHard &&
      pTags === f.pTags
    );
  }

  /// **Changes arrived: take them, when this note holds nothing unsaved** (2026-10-17,
  /// `decisions.md#sync`). Without this a note opened before a get kept the old version, and the
  /// first keystroke after it was refused as stale and shown as *"someone else changed this
  /// note"* — between the owner's own two devices. With unsaved text the old behaviour stands:
  /// both versions shown, nothing lost.
  let arrivalsSeen = untrack(() => arrivals.count);
  $effect(() => {
    const count = arrivals.count;
    if (count === arrivalsSeen) return;
    arrivalsSeen = count;
    untrack(() => void takeWhatArrived());
  });
  async function takeWhatArrived() {
    const held = note;
    if (!held || !holdsNothingUnsaved(held)) return;
    const fresh = await getNote(held.id).catch(() => null);
    // Re-checked after the wait: a keystroke in between makes this no longer safe.
    if (!fresh || note?.id !== held.id || !holdsNothingUnsaved(held)) return;
    if (fresh.version !== base || formChanged(held, fresh)) adopt(fresh);
  }
  function formChanged(a: ObjectMeta, b: ObjectMeta): boolean {
    return JSON.stringify(formOf(a)) !== JSON.stringify(formOf(b));
  }

  /// **About to edit: be level first.** The loop backs up now if another device has sent to this
  /// vault, and `takeWhatArrived` puts the newest text in front of the first keystroke.
  $effect(() => {
    if (editing && note) {
      const vault = note.vault;
      untrack(() => startingToEdit(vault));
    }
  });

  /// The vault this note was written in during this visit, if any — what leaving it should send.
  let wroteIn: string | null = null;
  function reportSaved() {
    if (note) wroteIn = note.vault;
    onsaved?.();
  }

  // Render the read view when not editing (a textarea holds the literal bytes).
  // Revoke the previous render's object URLs first — innerHTML is about to
  // replace the elements that hold them.
  //
  // **Drawn again only when there is something new to draw** (2026-10-18). Changing a date or a tag
  // gives `note` a new value with the same text, and that used to rebuild the whole view — images
  // asked for again, the page jumping. The key is what the drawing depends on: the element (a new
  // one after every edit, which must be drawn), the note, its text, and `loaded` — bumped whenever
  // the note comes fresh from the server, so a reload still redraws embeds and newly arrived
  // pictures exactly as before. And when it is drawn again, the reader stays where they were.
  let drawn: { el: HTMLElement; id: string; body: string; loaded: number } | null = null;
  $effect(() => {
    if (note && content && !editing) {
      const el = content;
      const key = { el, id: note.id, body: note.body, loaded };
      if (
        drawn &&
        drawn.el === el &&
        drawn.id === key.id &&
        drawn.body === key.body &&
        drawn.loaded === key.loaded
      )
        return;
      const scroller = scrollerOf(el);
      const top = drawn?.el === el && drawn.id === key.id ? scroller?.scrollTop : undefined;
      revokeAssets();
      drawn = null;
      renderInto(el, note.body, resolveAsset, resolveNote, resolveEmbed)
        .then(() => {
          drawn = key;
          if (top !== undefined && scroller) scroller.scrollTop = top;
          showPlace();
          enableReadWidgets();
          arrive();
          // Opened from Home's *To review*: in Recall. Drawn again while in Recall: covered again.
          if (note && takeRecall(note.id)) enterRecall();
          else if (recall) prepareRecall();
        })
        .catch((e) => (error = String(e)));
    }
  });

  /** Words a followed link is waiting to show in this note (`place.ts`): shown in the middle of
   *  the view and marked a moment, or, when they are no longer here, said. */
  function arrive() {
    if (!note || !content || editing) return;
    const q = takeArrival(note.id);
    if (!q) return;
    const r = findQuote(content, q);
    if (r) return showArrival(r);
    notice = 'These words are no longer in this note.';
    setTimeout(() => {
      if (notice === 'These words are no longer in this note.') notice = null;
    }, 6000);
  }
  // A link to a place in the note already on screen: no new drawing, so take the words now.
  $effect(() => {
    const on = (e: Event) => {
      if (drawn && note && (e as CustomEvent<string>).detail === note.id) arrive();
    };
    addEventListener(ARRIVAL_EVENT, on);
    return () => removeEventListener(ARRIVAL_EVENT, on);
  });

  /** The element that scrolls the read view: itself, or the nearest ancestor that scrolls. */
  function scrollerOf(el: HTMLElement): HTMLElement | null {
    for (let n: HTMLElement | null = el; n; n = n.parentElement) {
      const y = getComputedStyle(n).overflowY;
      if (y === 'auto' || y === 'scroll') return n;
    }
    return null;
  }

  // Make this note's own read-view widgets interactive after each render. **Embedded notes' widgets
  // stay inert** — `![](note:id)` renders another file's atom inline; it is read-only here (its owner
  // edits it in its own pane), and excluding it is what keeps the tap→source ordinals counting only
  // *our* elements.
  function enableReadWidgets() {
    if (!content) return;
    // GFM renders `- [ ]` as a *disabled* checkbox — enable ours so a tap flips the body byte.
    for (const box of content.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      if (box.closest('.note-embed')) continue;
      box.disabled = false;
      box.classList.add('task-toggle');
      box.closest('li')?.classList.toggle('task-done', box.checked); // strike done items on load
    }
    // A callout's type badge becomes a picker handle on ours (embedded callouts stay a plain label).
    for (const kind of content.querySelectorAll<HTMLElement>('.callout-kind')) {
      if (kind.closest('.note-embed')) continue;
      kind.classList.add('pickable');
    }
    // Table cells in our own tables get a text cursor — a tap edits them in place.
    for (const cell of content.querySelectorAll<HTMLElement>('td, th')) {
      if (cell.closest('.note-embed')) continue;
      cell.classList.add('cell-edit');
    }
  }

  // A `note:` chip needs the target's live title/status. `get` already returns
  // them (it over-fetches the body, which a chip ignores — not worth a second IPC
  // command until it measures). A missing note resolves to null and the chip
  // degrades to a placeholder.
  async function resolveNote(refId: string): Promise<ResolvedNote | null> {
    const n = await getNote(refId);
    return n && { id: n.id, type: n.type, title: n.title, status: n.status };
  }

  /** ⋯ → Export, as the note reads. Being written, there is no reading view on the page: one is drawn. */
  async function exported(to: (title: string, read: HTMLElement) => Promise<void>) {
    if (!note) return;
    try {
      let read = content;
      if (!read) {
        read = document.createElement('div');
        await renderInto(read, draft, resolveAsset, resolveNote, resolveEmbed);
      }
      await to(noteName(note) ?? 'note', read);
    } catch (e) {
      error = String(e);
    }
  }

  // A `![alt](note:id)` embed needs the target's body to render it inline. `get` returns it; the
  // recursion depth/cycle guard lives in render.ts. A missing target degrades to a placeholder.
  async function resolveEmbed(refId: string): Promise<ResolvedEmbed | null> {
    const n = await getNote(refId).catch(() => null);
    if (!n) return null;
    if (n.props?.view !== 'board') return { title: n.title, body: n.body };
    const again = async () => (await getNote(refId))?.body ?? null;
    return { title: n.title, body: n.body, board: { open: () => onnavigate?.(refId), again } };
  }

  // One delegated listener for every chip and checkbox in the pane — both are created by
  // render.ts, so binding per-element would mean re-binding on every render.
  function onReadClick(e: MouseEvent) {
    const el = e.target as HTMLElement | null;
    // In Recall a tap shows what it covers, and never edits.
    if (recall) {
      const c = el?.closest<HTMLElement>(COVER);
      if (c && content?.contains(c) && !c.closest('.note-embed')) show(c);
      e.preventDefault();
      return;
    }
    const box = el?.closest<HTMLInputElement>('input[type="checkbox"]');
    if (box && !box.closest('.note-embed')) {
      // We drive `checked` from the source we patch, not the browser's default toggle.
      e.preventDefault();
      toggleTask(box);
      return;
    }
    const kind = el?.closest<HTMLElement>('.callout-kind');
    if (kind && !kind.closest('.note-embed')) {
      e.preventDefault();
      openCalloutPicker(kind);
      return;
    }
    const chip = el?.closest<HTMLElement>('.note-chip');
    const target = chip?.dataset.noteId;
    if (target) {
      // A quote's source line: the note opens at the quoted words (`place.ts`).
      const q = chip?.dataset.place ? fragmentQuote(chip.dataset.place) : null;
      if (q) expectArrival(target, q);
      onnavigate?.(target);
      return;
    }
    // A link into the manual (`resolveManual`, 2026-10-24): its reader, at that page and section.
    const manual = el?.closest<HTMLElement>('.manual-link');
    if (manual?.dataset.manualPage) {
      e.preventDefault();
      openManual(manual.dataset.manualPage, manual.dataset.manualSection);
      return;
    }
    // **A highlight has its own meaning** (`decisions.md` 2026-11-29): a tap offers to remove it,
    // or to edit there, the way a checkbox or a callout badge is not "edit this" either.
    const mark = el?.closest<HTMLElement>('mark');
    if (mark && !mark.closest('.note-embed') && content?.contains(mark)) {
      const sel = window.getSelection();
      if (!(sel && !sel.isCollapsed)) {
        e.preventDefault();
        markPick = { el: mark, x: e.clientX, y: e.clientY };
        return;
      }
    }
    const cell = el?.closest<HTMLTableCellElement>('td, th');
    if (cell && !cell.closest('.note-embed')) {
      e.preventDefault();
      openCellEditor(cell);
      return;
    }
    // **Anything else is "edit this"** — one click or tap, on every device (`decisions.md#ui`,
    // 2026-10-11). It replaced a double-click and an Edit entry under the ＋.
    //
    // Two things are not a request to edit. A link, a button, an input or a player already has a
    // meaning. And **a click that ends a drag-selection** is somebody selecting text to copy: the
    // browser fires `click` on mouse-up all the same, so without this the reading view could no
    // longer be selected from at all.
    if (el?.closest('a, button, input, select, textarea, summary, video, audio, iframe')) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && content?.contains(sel.anchorNode)) return;
    void openEditor(offsetAtPoint(e.clientX, e.clientY));
  }

  // The byte offset of the state char inside each GFM task marker (`- [ ]` / `- [x]`), in document
  // order, skipping fenced code blocks — which `marked` also does, so the Nth position here lines up
  // exactly with the Nth rendered checkbox. A task marker is a literal token, so this ordinal is
  // exact (unlike locate.ts's word-ordinal, which invisible syntax can shift).
  function taskMarkerPositions(src: string): number[] {
    const out: number[] = [];
    let fenced = false;
    let offset = 0;
    for (const line of src.split('\n')) {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
      } else if (!fenced) {
        const m = /^(\s*[-*+] +)\[[ xX]\]/.exec(line);
        if (m) out.push(offset + m[1].length + 1); // the char between the brackets
      }
      offset += line.length + 1; // + the '\n'
    }
    return out;
  }

  // Toggle the tapped checkbox by flipping exactly its `[ ]`↔`[x]` byte in the source, then persist.
  // The rendered box is updated in place (no full re-render — that would re-run KaTeX/Mermaid over
  // the whole note for one tap); the read view and the source stay in agreement because a checkbox's
  // rendered state is a total function of the byte we just wrote.
  function toggleTask(box: HTMLInputElement) {
    if (!note || editing || !content) return;
    const boxes = [...content.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].filter(
      (b) => !b.closest('.note-embed'),
    );
    const idx = boxes.indexOf(box);
    const positions = taskMarkerPositions(draft);
    // If the counts ever disagree (an edge the ordinal can't resolve), bail rather than mis-toggle.
    // **The count, not just the index** — an index in range says nothing when the two lists are
    // different lengths, and then the Nth box is not the Nth marker and this writes the wrong byte
    // and saves it. A conflicted note is exactly that edge: `=======` is a setext underline, so it
    // swallows the task line above it into a heading and the box disappears from the read view
    // while the marker is still there in the source. Sentence-granular markers put that shape on
    // any task line long enough to hold two sentences, which is what made this worth fixing.
    if (idx < 0 || boxes.length !== positions.length) return;
    const at = positions[idx];
    const checked = draft[at] !== ' ';
    draft = draft.slice(0, at) + (checked ? ' ' : 'x') + draft.slice(at + 1);
    box.checked = !checked;
    box.closest('li')?.classList.toggle('task-done', !checked);
    void saveTask();
  }

  // The callout-type picker. It opens against the tapped type badge (`el`, placed by `popup`); `el` and
  // `idx` say which callout the pick rewrites. The vocabulary is the closed `CALLOUT_TYPES` — data
  // SELECTS a type from a fixed set, it never supplies one (the no-plugin-API line).
  let calloutPick = $state<{ el: HTMLElement; idx: number } | null>(null);
  const CALLOUT_OPTIONS = CALLOUT_TYPES;

  // The `[!type]` token span of each valid callout, in document order, skipping fenced code —
  // exactly the callouts `marked` renders, so the Nth here is the Nth in the read view.
  function calloutTypePositions(src: string): { at: number; len: number }[] {
    const out: { at: number; len: number }[] = [];
    let fenced = false;
    let offset = 0;
    for (const line of src.split('\n')) {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
      } else if (!fenced) {
        const m = /^> \[!([a-z]+)\]/.exec(line);
        if (m && (CALLOUT_TYPES as readonly string[]).includes(m[1])) {
          out.push({ at: offset + m[0].indexOf('[!') + 2, len: m[1].length });
        }
      }
      offset += line.length + 1;
    }
    return out;
  }

  function openCalloutPicker(kindEl: HTMLElement) {
    if (!note || editing || !content) return;
    const callouts = [...content.querySelectorAll<HTMLElement>('.callout')].filter(
      (c) => !c.closest('.note-embed'),
    );
    const idx = callouts.indexOf(kindEl.closest('.callout') as HTMLElement);
    if (idx < 0) return;
    calloutPick = { el: kindEl, idx };
  }

  // Rewrite the tapped callout's `[!type]` to the chosen kind, in place (swap the class + label, no
  // whole-note re-render), and persist the one-token source change.
  function pickCallout(kind: string) {
    const pick = calloutPick;
    calloutPick = null;
    if (!pick || !note) return;
    const positions = calloutTypePositions(draft);
    if (pick.idx >= positions.length) return; // ordinal drift — bail rather than mis-edit
    const { at, len } = positions[pick.idx];
    if (draft.slice(at, at + len) === kind) return; // no change
    draft = draft.slice(0, at) + kind + draft.slice(at + len);
    const callout = pick.el.closest('.callout');
    if (callout) callout.className = `callout callout-${kind}`;
    pick.el.textContent = kind;
    pick.el.dataset.kind = kind;
    void saveTask();
  }

  // ---- Table cell editing (deliberately conservative) ----
  //
  // Tap a cell in one of this note's tables to edit it in place. It only handles a plain **bordered**
  // GFM row (`| a | b |`) and **bails** on anything it can't map exactly — ragged rows, a column past
  // the source, a non-bordered row — rather than risk mangling a table. Byte-for-byte beats coverage.
  let cellEdit = $state<{
    at: number;
    len: number;
    value: string;
    top: number;
    left: number;
    width: number;
    height: number;
  } | null>(null);

  function isTableSeparator(line: string): boolean {
    return line.includes('-') && /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(line);
  }

  // The lines of the Nth GFM table block in the source (skipping fenced code), each with its byte
  // offset. Index 0 is the header, 1 the separator, 2+ the body rows — matching the read DOM.
  function nthTableBlock(src: string, n: number): { text: string; offset: number }[] | null {
    const lines = src.split('\n');
    const offsets: number[] = [];
    let o = 0;
    for (const l of lines) {
      offsets.push(o);
      o += l.length + 1;
    }
    let fenced = false;
    let count = -1;
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*(```|~~~)/.test(lines[i])) {
        fenced = !fenced;
        continue;
      }
      if (fenced) continue;
      if (lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        let j = i + 2;
        while (j < lines.length && lines[j].includes('|') && !/^\s*(```|~~~)/.test(lines[j])) j++;
        count++;
        if (count === n) {
          const out: { text: string; offset: number }[] = [];
          for (let k = i; k < j; k++) out.push({ text: lines[k], offset: offsets[k] });
          return out;
        }
        i = j - 1;
      }
    }
    return null;
  }

  // The cells of one bordered row (`| a | b |`) as byte ranges of the content between consecutive
  // unescaped pipes. null for a non-bordered row — we don't edit those.
  function parseBorderedRow(line: string): { start: number; end: number; text: string }[] | null {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
    const pipes: number[] = [];
    for (let k = 0; k < line.length; k++)
      if (line[k] === '|' && line[k - 1] !== '\\') pipes.push(k);
    if (pipes.length < 2) return null;
    const cells: { start: number; end: number; text: string }[] = [];
    for (let k = 0; k < pipes.length - 1; k++) {
      cells.push({
        start: pipes[k] + 1,
        end: pipes[k + 1],
        text: line.slice(pipes[k] + 1, pipes[k + 1]),
      });
    }
    return cells;
  }

  // Map a tapped DOM cell to its exact source byte range, or null if it can't be mapped safely.
  function cellSourceSpan(
    cell: HTMLTableCellElement,
  ): { at: number; len: number; value: string } | null {
    if (!content) return null;
    const table = cell.closest('table');
    if (!table) return null;
    const tables = [...content.querySelectorAll('table')].filter((t) => !t.closest('.note-embed'));
    const tIdx = tables.indexOf(table);
    if (tIdx < 0) return null;
    const tr = cell.closest('tr');
    if (!tr) return null;
    const inHead = !!cell.closest('thead');
    const bodyRows = [...table.querySelectorAll('tbody tr')];
    const lineIdx = inHead ? 0 : 2 + bodyRows.indexOf(tr);
    const block = nthTableBlock(draft, tIdx);
    if (!block || lineIdx < 0 || lineIdx >= block.length) return null;
    const cells = parseBorderedRow(block[lineIdx].text);
    const col = cell.cellIndex;
    if (!cells || col < 0 || col >= cells.length) return null;
    const c = cells[col];
    return { at: block[lineIdx].offset + c.start, len: c.end - c.start, value: c.text.trim() };
  }

  function openCellEditor(cell: HTMLTableCellElement) {
    if (!note || editing) return;
    const span = cellSourceSpan(cell);
    if (!span) return; // can't map safely — leave the cell read-only
    const r = cell.getBoundingClientRect();
    cellEdit = { ...span, top: r.top, left: r.left, width: r.width, height: r.height };
  }

  // Replace just this cell's content, escaping any pipe and flattening newlines so the table can't
  // break; save re-renders the table with the new (Markdown) content — the one place a re-render is
  // the point, not a cost.
  function commitCell() {
    const c = cellEdit;
    cellEdit = null;
    if (!c || !note) return;
    const clean = c.value
      .replace(/[\r\n]+/g, ' ')
      .replace(/\|/g, '\\|')
      .trim();
    const replacement = ` ${clean} `;
    if (draft.slice(c.at, c.at + c.len) === replacement) return; // no change
    draft = draft.slice(0, c.at) + replacement + draft.slice(c.at + c.len);
    void saveTask();
  }

  function autofocus(node: HTMLInputElement) {
    node.focus();
    node.select();
  }

  // A checkbox tap must not be violent on conflict. Where `save`/`onSaveRejected` reopens the editor
  // with `<<<<<<<` markers (right for a lost paragraph), a tap just re-syncs to disk and asks for a
  // re-tap — losing nothing, since the only edit was one byte we can safely redo.
  async function saveTask() {
    if (!note) return;
    const id = note.id;
    const body = draft;
    try {
      // Through the same queue as typing (`writeBody`), so a tap during an autosave waits for it.
      if ((await writeBody(id, body)) === null || note?.id !== id) return;
      note = { ...note, body };
      saved = draft === body;
      reportSaved();
    } catch (e) {
      if (note?.id !== id) return;
      if (String(e).includes('changed on disk')) {
        const fresh = await getNote(id).catch(() => null);
        if (fresh && note?.id === id) {
          loaded++;
          note = fresh;
          draft = fresh.body;
          base = fresh.version;
        }
        error = 'This note changed on disk — reloaded it. Tap again.';
      } else {
        error = String(e);
      }
    }
  }

  // ---- Recall and review (`review.ts`; `decisions.md` 2026-11-29) ----
  //
  // ⋯ → Recall draws the note with what was highlighted covered, and the answer of each
  // `question :: answer` line too; a tap shows one. It changes how the note is drawn, never its text:
  // in Recall a click shows, it never edits, and Back leaves (a layer, like the menus). Done asks how
  // it went, and Again · Good · Easy set when the note comes back (`review`, `review_gap`).

  let recall = $state(false);
  let grading = $state(false);
  /** How many things are covered, and how many are still hidden. */
  let covers = $state({ all: 0, hidden: 0 });

  const COVER = 'mark, .recall-answer';
  const ownCovers = () =>
    content
      ? [...content.querySelectorAll<HTMLElement>(COVER)].filter((c) => !c.closest('.note-embed'))
      : [];

  /** Wrap the answer of each `question :: answer` paragraph or list item, and make every cover
   *  something a tap or a key can show. Elements made with `createElement`, never markup. */
  function prepareRecall() {
    if (!content) return;
    for (const block of content.querySelectorAll<HTMLElement>('p, li')) {
      if (block.closest('.note-embed') || block.querySelector('.recall-answer')) continue;
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
        if (t.parentElement?.closest('li') !== block.closest('li') && block.tagName === 'LI') break;
        const at = t.data.indexOf(' :: ');
        if (at === -1) continue;
        const tail = t.splitText(at + 4);
        const span = document.createElement('span');
        span.className = 'recall-answer';
        // The answer: the rest of this text and whatever follows it in the same parent, up to a
        // nested list (whose items are their own questions).
        const parent = tail.parentNode!;
        parent.insertBefore(span, tail);
        for (let n: ChildNode | null = tail; n;) {
          const nx: ChildNode | null = n.nextSibling;
          if (n instanceof HTMLElement && /^(UL|OL)$/.test(n.tagName)) break;
          span.appendChild(n);
          n = nx;
        }
        break;
      }
    }
    for (const c of ownCovers()) {
      c.tabIndex = 0;
      c.setAttribute('role', 'button');
      if (!c.classList.contains('shown')) c.setAttribute('aria-label', 'hidden, tap to show');
    }
    count();
  }
  function count() {
    const all = ownCovers();
    covers = { all: all.length, hidden: all.filter((c) => !c.classList.contains('shown')).length };
  }
  function show(c: HTMLElement) {
    c.classList.add('shown');
    c.removeAttribute('aria-label');
    count();
  }
  function enterRecall() {
    if (!note || editing) return;
    recall = true;
    grading = false;
    void tick().then(prepareRecall);
  }
  /** Leave Recall: the covers go and the note reads as written again. */
  function leaveRecall() {
    recall = false;
    grading = false;
    for (const c of ownCovers()) {
      c.classList.remove('shown');
      c.removeAttribute('tabindex');
      c.removeAttribute('role');
      c.removeAttribute('aria-label');
      if (c.classList.contains('recall-answer')) c.replaceWith(...c.childNodes);
    }
  }
  const showNext = () => {
    const c = ownCovers().find((x) => !x.classList.contains('shown'));
    if (c) {
      show(c);
      c.scrollIntoView?.({ block: 'nearest' });
    }
  };
  const showAll = () => ownCovers().forEach(show);

  /** How it went sets when the note comes back. `null`: not now — nothing is written. */
  async function gradeRecall(g: Grade | null) {
    const n = note;
    leaveRecall();
    if (!g || !n) return;
    const props = reviewProps(gapOf(n.props?.review_gap), g, appToday());
    try {
      await setPropertiesUndoable(n.id, props, `review of “${noteName(n) ?? 'a note'}”`);
      if (note?.id === n.id) note = { ...note, props: { ...note.props, ...props } };
      notice = `Back for review on ${props.review}.`;
      setTimeout(() => {
        if (notice === `Back for review on ${props.review}.`) notice = null;
      }, 6000);
    } catch (e) {
      error = String(e);
    }
  }

  // ---- Highlights (`highlight.ts`; `decisions.md` 2026-11-29) ----
  //
  // A selection in the read view is highlighted from the selection's own button (`SelectionBring`),
  // which hands the range to this pane (`fm-highlight` on the read view): only the pane knows its
  // text and how to save it. The write goes through the same queue as a checkbox tap, and onto the
  // undo stack, so Undo (the toast's, Ctrl+Z, the ↶ menu) takes it back.

  /** The tapped highlight, for its small menu: Remove highlight · Edit here. */
  let markPick = $state<{ el: HTMLElement; x: number; y: number } | null>(null);

  /** Put `to` in place of `from` as the note's text: through this pane when it shows the note, or
   *  through the server's lost-update guard when it has moved on. */
  async function replaceBody(id: string, from: string, to: string) {
    if (note?.id === id && !editing) {
      if (draft !== from) throw new Error('This note has changed since; nothing was undone.');
      draft = to;
      await saveTask();
      return;
    }
    const n = await getNote(id);
    if (!n) throw new Error('that note no longer exists');
    if (n.body !== from) throw new Error('This note has changed since; nothing was undone.');
    await updateBody(id, to, n.version);
  }

  /** Save a highlight change made to the text, as one undoable step. */
  async function saveHighlight(next: string, label: string) {
    if (!note) return;
    const id = note.id;
    const before = draft;
    draft = next;
    await saveTask();
    if (note?.id !== id || note.body !== next) return;
    record({
      label: `${label} in “${noteName(note) ?? 'a note'}”`,
      undo: () => replaceBody(id, next, before),
      redo: () => replaceBody(id, before, next),
    });
  }

  /** Highlight what is selected in the read view. Answers what to tell the person. */
  async function highlightSelection(range: Range): Promise<{ ok: boolean; text: string }> {
    if (!note || editing || !content || !content.contains(range.commonAncestorContainer))
      return { ok: false, text: 'Select words in the note to highlight them.' };
    const selected = range.toString();
    const before = shownText(content, { node: range.startContainer, offset: range.startOffset });
    const r = sourceRange(
      draft,
      selected,
      countShown(before, selected),
      countShown(shownText(content), selected),
    );
    const next = r && wrap(draft, r.from, r.to);
    if (!next)
      return { ok: false, text: 'Couldn’t place a highlight here; edit the note to mark it.' };
    await saveHighlight(next, 'a highlight');
    getSelection()?.removeAllRanges();
    return { ok: true, text: 'Highlighted' };
  }

  /** Take the tapped highlight's marks away. */
  async function removeMark(el: HTMLElement) {
    markPick = null;
    if (!content) return;
    const marks = [...content.querySelectorAll<HTMLElement>('mark')].filter(
      (m) => !m.closest('.note-embed'),
    );
    const idx = marks.indexOf(el);
    // Bail rather than unmark the wrong one if the counts disagree (as `toggleTask` does).
    if (idx < 0 || marks.length !== highlightSpans(draft).length) {
      notice = 'Couldn’t tell which highlight this is; edit the note to remove it.';
      return;
    }
    const next = unwrap(draft, idx);
    if (next !== null) await saveHighlight(next, 'removed a highlight');
  }

  // The read view takes a highlight from the selection's button (`SelectionBring`).
  $effect(() => {
    const el = content;
    if (!el) return;
    const on = (e: Event) => {
      const d = (
        e as CustomEvent<{ range: Range; reply: (r: { ok: boolean; text: string }) => void }>
      ).detail;
      void highlightSelection(d.range).then(d.reply, (err) =>
        d.reply({ ok: false, text: String(err) }),
      );
    };
    el.addEventListener('fm-highlight', on);
    return () => el.removeEventListener('fm-highlight', on);
  });

  // ---- Formatting toolbar ----
  //
  // Bold, Italic, Highlight, Code, Colour, Link, and a ¶ block menu. Each wraps the **selected
  // bytes** in the right Markdown (or the closed-vocab `[…]{.token}`), byte-for-byte source.
  //
  // **One presentation: a bar that appears while text is selected, and only then** — on every
  // device, placed by pointer. With a precise pointer it floats *above* the selection. On **touch**
  // it sits *below* the selection's last line, past the drag handles, because Android's own
  // Cut/Copy menu takes the space above any selection — which is what hid the float there, and why
  // touch used to get a persistent strip instead. That strip is gone (2026-09-11, `decisions.md#ui`):
  // `.editor-wrap` is a flex row, so it sat *beside* the textarea as a column a third of a phone
  // wide, and the owner asked for the options on a selection, the way other systems offer them.
  const coarsePointer =
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(pointer: coarse)').matches
      : false;
  /// The selection the bar opens against (`popup`), in viewport coordinates: its first line with a
  /// precise pointer, where the bar sits above it, and its last line on touch, where it sits below —
  /// past the drag handles (`HANDLES`), and clear of the phone's own copy and paste bar above.
  let fmtBar = $state<Box | null>(null);
  const HANDLES = 30;
  let colorOpen = $state(false);
  let blockOpen = $state(false);

  // Position (or hide) the bar for the current selection.
  function onEditorSelect() {
    const el = editorEl;
    if (!el) return;
    const { from: s, to: e } = el.selection();
    if (s === e) {
      fmtBar = null;
      colorOpen = false;
      blockOpen = false;
      return;
    }
    // Touch: the selection's last line, since the bar goes below it; otherwise its first. `popup` keeps
    // the bar on the screen and above the keyboard, which is what the clamps here used to guess at.
    const at = el.caretBox(coarsePointer ? e : s);
    fmtBar = { top: at.top, bottom: at.top + (at.lineHeight || 22), left: at.left, right: at.left };
  }

  // A touch selection is made with a long press and moved with drag handles, which send no `mouseup`
  // or `keyup` — `selectionchange` is the event that follows the handles.
  $effect(() => {
    if (!coarsePointer) return;
    const follow = () => {
      if (editorEl?.hasFocus()) onEditorSelect();
    };
    document.addEventListener('selectionchange', follow);
    return () => document.removeEventListener('selectionchange', follow);
  });

  /** Is `s..e` already wrapped in `before`/`after`? For `*` and `**` the whole run of stars on each
   *  side is counted: italic over **bold** sits in a run of two, which is bold and not italic, so
   *  italic is added (`***x***`) rather than one star of the bold being taken away. */
  function wrappedIn(s: number, e: number, before: string, after: string): boolean {
    if (before === after && /^\*+$/.test(before)) {
      let l = 0;
      while (draft[s - 1 - l] === '*') l++;
      let r = 0;
      while (draft[e + r] === '*') r++;
      return before === '*' ? l % 2 === 1 && r % 2 === 1 : l >= 2 && r >= 2;
    }
    return (
      draft.slice(s - before.length, s) === before && draft.slice(e, e + after.length) === after
    );
  }

  // Wrap (or, if already wrapped, unwrap — a real toggle) the selection with `before`/`after`.
  async function wrapSel(before: string, after: string, placeholder = '') {
    const el = editorEl;
    if (!el) return;
    colorOpen = false;
    const { from: s, to: e } = el.selection();
    const inner = draft.slice(s, e);
    const wrapped = wrappedIn(s, e, before, after);
    if (wrapped) {
      draft = draft.slice(0, s - before.length) + inner + draft.slice(e + after.length);
      onInput();
      await tick();
      el.focus();
      el.select(s - before.length, e - before.length);
    } else {
      const text = inner || placeholder;
      draft = draft.slice(0, s) + before + text + after + draft.slice(e);
      onInput();
      await tick();
      el.focus();
      el.select(s + before.length, s + before.length + text.length);
    }
    onEditorSelect();
  }

  // A link keeps the selected text as the label and drops the caret in an empty `()` to type the URL.
  async function insertLink() {
    const el = editorEl;
    if (!el) return;
    const { from: s, to: e } = el.selection();
    const text = draft.slice(s, e) || 'text';
    draft = draft.slice(0, s) + `[${text}]()` + draft.slice(e);
    onInput();
    await tick();
    el.focus();
    const caret = s + text.length + 3; // after "[text]("
    el.select(caret);
    fmtBar = null;
  }

  // Block formats work on whole lines: expand the selection to the lines it touches, transform each,
  // and reselect the result. Byte-for-byte source, same as the inline wraps.
  async function transformLines(fn: (lines: string[]) => string[]) {
    const el = editorEl;
    if (!el) return;
    colorOpen = false;
    blockOpen = false;
    const { from: s, to: e } = el.selection();
    const from = draft.lastIndexOf('\n', s - 1) + 1;
    const nl = draft.indexOf('\n', e);
    const to = nl === -1 ? draft.length : nl;
    const out = fn(draft.slice(from, to).split('\n')).join('\n');
    draft = draft.slice(0, from) + out + draft.slice(to);
    onInput();
    await tick();
    el.focus();
    el.select(from, from + out.length);
    onEditorSelect();
  }

  // Set the heading level, replacing any marker already there (so H2 over an H1 line just re-levels).
  const heading = (n: number) =>
    transformLines((lines) => lines.map((l) => '#'.repeat(n) + ' ' + l.replace(/^#{1,6}\s+/, '')));
  // Bullet list — a toggle: if every line is already a bullet, strip it.
  const bullets = () =>
    transformLines((lines) =>
      lines.every((l) => /^\s*[-*+]\s+/.test(l))
        ? lines.map((l) => l.replace(/^(\s*)[-*+]\s+/, '$1'))
        : lines.map((l) => '- ' + l.replace(/^\s*[-*+]\s+/, '')),
    );
  const numbered = () =>
    transformLines((lines) => lines.map((l, i) => `${i + 1}. ` + l.replace(/^\s*\d+\.\s+/, '')));
  const quoteSel = () => transformLines((lines) => lines.map((l) => `> ${l.replace(/^>\s?/, '')}`));
  // **There is no Callout entry** (the owner, 2026-10-11: a quote and a callout are the same thing
  // in practice, keep only Quote). A callout is still a quote whose first line carries `[!kind]`,
  // still drawn as a labelled box, and its kind is still changed from its badge; it is written by
  // typing `[!note]` after the `>`.

  // Checklist item — a toggle like `bullets`: every line already a box loses it, otherwise each
  // line becomes one (a plain bullet is upgraded rather than doubled).
  const checklist = () =>
    transformLines((lines) =>
      lines.every((l) => /^\s*[-*+]\s+\[[ xX]\]\s/.test(l))
        ? lines.map((l) => l.replace(/^(\s*)[-*+]\s+\[[ xX]\]\s+/, '$1'))
        : lines.map((l) => '- [ ] ' + l.replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/, '')),
    );

  // ---- The quick row: what is reached for while typing on a touch screen ----
  //
  // One row at the bottom of the note — the top of the keyboard when it is up — with record, add a
  // photo or file, checklist, bullet and text style (`decisions.md#ui`, 2026-10-11). Every button
  // calls something the ＋ window or the selection bar already does; nothing lives only here.
  // **Touch only**: a precise pointer has a keyboard for these marks and no on-screen one to sit
  // above. It is `position: sticky` under the text, so it can never sit beside it — the failure
  // that retired the last persistent strip.
  let quickMedia = $state(false);
  let quickText = $state(false);
  function closeQuick() {
    quickMedia = false;
    quickText = false;
  }

  /** Run a line format from the quick row. `transformLines` reselects the lines it changed, which
   *  is right for a selection and wrong for a bare caret: the next key would replace the line. So
   *  when nothing was selected the caret goes to the end of the line and writing continues. */
  async function quickLines(run: () => Promise<void>) {
    const el = editorEl;
    if (!el) return;
    closeQuick();
    const before = el.selection();
    const bare = before.from === before.to;
    await run();
    if (bare) {
      el.select(el.selection().to);
      fmtBar = null;
    }
  }

  // Debounced save: typing stops -> 500 ms -> atomic write via update_body.
  // Also re-evaluate the slash-menu trigger against the new caret.
  function onInput() {
    saved = false;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 500);
    detectSlash();
    onEditorSelect(); // typing replaces the selection → refresh/hide the float
  }

  /// Write now, because we may not get another chance.
  ///
  /// The debounce is 500 ms of "still typing", which assumes the page will still be here in 500 ms.
  /// On Android that assumption is wrong in the ordinary case, not the exotic one: tao's event loop
  /// calls `process::exit` when the last window closes, so **Back is a kill** — no unwinding, no
  /// destructors — and swipe-away and an LMKD reclaim are a `SIGKILL`. Whatever the platform does
  /// give us notice of, we spend on the pending write.
  ///
  /// **Not a complete fix, and the gap is recorded** (`known-issues.md`): a WebView is not
  /// guaranteed to deliver `visibilitychange` before the Activity is torn down, so on Android this
  /// is a best-effort narrowing of the window rather than a guarantee. It is exact in a browser,
  /// where these events are specified.
  function flushPendingSave() {
    if (saved || !note) return;
    clearTimeout(saveTimer);
    void save();
  }
  function onPageHidden() {
    if (typeof document === 'undefined' || document.visibilityState === 'hidden') {
      flushPendingSave();
      // The last word typed a moment ago: the tab may be unloaded from here on.
      if (editing) notePlace(0);
    }
  }
  /// **An update is about to restart the program** (`updater.svelte.ts`): write what is pending and
  /// hand the updater the write, so it waits for this text to land before the program goes.
  $effect(() => {
    const onSaveNow = (e: Event) => {
      if (saved || !note) return;
      clearTimeout(saveTimer);
      (e as CustomEvent<Promise<unknown>[]>).detail.push(save());
    };
    window.addEventListener(SAVE_NOW, onSaveNow);
    return () => window.removeEventListener(SAVE_NOW, onSaveNow);
  });

  /// **One body write at a time, each carrying the version the one before it returned.**
  ///
  /// The server refuses a write whose `base` is not the body on disk. Three paths write the body —
  /// the text autosave, a checkbox tap and a board — and each used to send `base` as it stood when
  /// *it* started, with nothing stopping a second write leaving while the first was in flight. A
  /// phone write routinely outlasts the 500 ms debounce (slower storage, and the vault lock a
  /// background commit holds), so the next autosave carried the version the first was replacing and
  /// was refused — and `onSaveRejected` took that for someone else's edit, dropping
  /// `<<<<<<< your unsaved edit` markers around the user's own text in a note nobody else had
  /// touched (a user's phone, 2026-09-11; `NotePanel.saveRace.svelte.test.ts`).
  ///
  /// So every body write queues here, and `base` is read when a write actually leaves — after the
  /// one before it has landed and moved it. A reply for a note this pane has since left may not set
  /// `base`; a queued write for such a note sends the version its predecessor returned, or with
  /// none is dropped (resolves `null`) rather than borrowing the new note's version.
  let bodyWrites: Promise<{ id: string; version: string } | null> = Promise.resolve(null);
  function writeBody(id: string, body: string): Promise<string | null> {
    const run = bodyWrites.then(async (prev) => {
      const from = note?.id === id ? base : prev?.id === id ? prev.version : null;
      if (from === null) return null;
      const version = await updateBody(id, body, from);
      if (note?.id === id) base = version;
      return version;
    });
    bodyWrites = run.then(
      (version) => (version === null ? null : { id, version }),
      () => null,
    );
    return run;
  }

  async function save() {
    if (!note) return;
    const id = note.id;
    const body = draft;
    try {
      if ((await writeBody(id, body)) === null || note?.id !== id) return;
      note = { ...note, body };
      // Saved only if nothing was typed while the write was in flight. If something was, the
      // debounce has already scheduled the next write, and `flushPendingSave` must still see it.
      saved = draft === body;
      reportSaved();
    } catch (e) {
      if (note?.id === id) await onSaveRejected(e);
    }
  }

  // The pane has been open across someone else's pull, and the note it is holding is no
  // longer the note on disk. The server refuses that write rather than letting a debounced
  // auto-save overwrite a merged paragraph — so what is left is to say so and show what
  // actually landed.
  //
  // **The draft is not thrown away.** It goes back in the editor beside their text, because
  // the one thing worse than a conflict is a conflict that ate what you were writing. This
  // is the same stance as the `.md` driver's: put both versions where a human can see them
  // and let them decide.
  async function onSaveRejected(e: unknown) {
    if (!note || !String(e).includes('changed on disk')) {
      error = String(e);
      return;
    }
    const mine = draft;
    // What the refused write was made from: the text last saved, at `base`.
    const from = note.body;
    const fresh = await getNote(note.id).catch(() => null);
    if (!fresh) {
      error = String(e);
      return;
    }
    // **Apart, they are put together** (`mergeEdits.ts`, 2026-12-21): a passage brought in at the
    // end while words were typed in the middle is no conflict. Saved again at once, from theirs.
    // The draft as it is now, words typed during the wait included. A board's text is a scene, which
    // two pieces of may not make: it is shown both ways, as before.
    const both = isBoard ? null : mergeEdits(from, draft, fresh.body);
    if (both !== null) {
      note = fresh;
      base = fresh.version;
      draft = both;
      saved = false;
      await save();
      return;
    }
    loaded++;
    note = fresh;
    // **`version`, not `updated`.** The server compares `base` against `version_of(body)` — a
    // content hash — so an RFC3339 stamp can never match. Assigning it here meant the *next*
    // save conflicted too, and the one after that: each pass re-entered this function, wrapped
    // the growing draft in another pair of markers, and never wrote a byte to disk. Closing the
    // tab then lost everything typed since the first conflict. Silent, compounding data loss.
    base = fresh.version;
    draft = `${fresh.body}\n\n<<<<<<< your unsaved edit\n${mine}\n>>>>>>>\n`;
    saved = false;
    error =
      'Someone else changed this note while you had it open. Their version is above; ' +
      'your unsaved edit is marked below it — merge the two and save.';
  }

  // A board note carries `view: board`; its body is an Excalidraw scene (JSON),
  // edited on a canvas instead of as text. Detection is a plain property check —
  // no new Kind (the model resists that).
  let isBoard = $derived(note?.props?.view === 'board');

  // **A passage from the browser** (`lib/web/bridge.svelte.ts`): added to the end of this note's text
  // and saved as typing is, so it is in the editor, undoable, and through the same conflict checks.
  $effect(() => {
    const ins = bridgeInbox.insert;
    if (!ins || !note || ins.id !== note.id) return;
    untrack(() => {
      bridgeInbox.insert = null;
      if (isBoard || isDiscussion) {
        ins.done({ ok: false, error: 'That note is a board or a discussion; open a text note.' });
        return;
      }
      draft = appendedText(draft, ins.text);
      void save().then(
        () => ins.done({ ok: draft.includes(ins.text.trim()), title: note?.title || undefined }),
        (e) => ins.done({ ok: false, error: String(e) }),
      );
    });
  });

  // **Undo, or the alternative** (*Link only instead*, *Keep the file*): what was brought in is
  // replaced in this note's text, saved the same way.
  $effect(() => {
    const r = bridgeInbox.replace;
    if (!r || !note || r.id !== note.id) return;
    untrack(() => {
      bridgeInbox.replace = null;
      const next = replacedText(draft, r.from, r.to);
      if (next == null) {
        r.done({ ok: false, error: 'It was changed since; edit the note by hand.' });
        return;
      }
      draft = next;
      void save().then(
        () => r.done({ ok: true, title: note?.title || undefined }),
        (e) => r.done({ ok: false, error: String(e) }),
      );
    });
  });

  /// **Which note this pane is showing — as a memo, so effects stop re-running on every save.**
  ///
  /// Two `$effect`s below want to fire when the pane changes note. Both read `note?.id`, and in
  /// Svelte 5 that subscribes them to the whole `note` signal, not to the id. `save()` does
  /// `note = { ...note, body: draft }` — a fresh object, so the signal is invalidated and both
  /// effects re-run — **every 500 ms of typing**, even though the id never moved.
  ///
  /// What that cost, and it is not just cost:
  ///  - `backlinks` has no `Text` predicate, so the server falls back to `load_all()`: every note
  ///    in every vault, YAML-hydrated, body-scanned, under the vault lock. Once per autosave.
  ///  - the discussion effect re-ran too, and on an ordinary note its `else` branch sets
  ///    `discOpen = false` — so opening a note's comment thread and then typing in the body
  ///    **closed the thread on the next autosave**. That is a functional defect reachable by
  ///    ordinary use, and it is the reason this is a fix and not an optimisation.
  ///
  /// A `$derived` returning an unchanged value is a genuine memo barrier — the runtime only bumps
  /// the derived's version when `!equals(value)` — so the effects below now re-run when the id
  /// really changes and not otherwise. `untrack` is not needed, and would be worse: it would hide
  /// the dependency rather than narrow it.
  let noteId = $derived(note?.id ?? null);

  // A first-class discussion — a note that is the root of its own thread (`thread_of` points at
  // itself, the self-anchor `create_discussion` writes). Its content is the conversation, not a
  // document, so the pane suppresses the read/edit body and shows the thread as the body.
  let isDiscussion = $derived(!!note && note.props?.thread_of === `note:${note.id}`);

  // Copy-to only makes sense when there is another vault to copy into — and not for a discussion,
  // whose "body" is a thread, so copying its (empty) prose is meaningless. Derived once so the
  // overflow item's guard and the copy popover's guard cannot disagree.
  let canCopy = $derived(otherVaults.length > 0 && !isDiscussion);

  // ── Discussion ────────────────────────────────────────────────────────────────────────
  // Collapsed by default and fetched on open. That is not laziness for its own sake: a
  // thread read is one full-corpus query on the server, so paying it on every note open
  // would put it on the hot path for notes nobody has discussed.
  let discOpen = $state(false);
  let discCount = $state(0);
  let discMessages = $state<ThreadMessage[]>([]);

  // "Linked from": notes whose body references this one. Fetched when the note changes (a store
  // scan on the server, no reverse index); shown only when there is at least one.
  let backRefs = $state<ObjectMeta[]>([]);
  $effect(() => {
    const id = noteId; // the memo, not `note?.id` — see `noteId` for what that cost
    backRefs = [];
    if (id)
      void ipcBacklinks(id)
        .then((r) => (backRefs = r))
        .catch(() => {});
  });
  let replyDraft = $state('');
  let replyTo = $state('');
  let discBusy = $state(false);
  let discError = $state<string | null>(null);

  async function loadThread() {
    if (!note) return;
    try {
      const t = await ipcThread(note.id);
      discMessages = t.messages;
      discCount = t.count;
      discError = null;
    } catch (e) {
      discError = String(e);
    }
  }

  // What the study agent is doing right now in this discussion — drives the live "working…" wheel.
  // `null` when idle, so the row shows only while a turn is in flight.
  // `draft` is the reply so far while Myrme writes it (Myrme's contract 1.9, 2026-10-25): shown under
  // the wheel in the posted reply's own style, and gone when the reply itself lands.
  let agentWorking = $state<{ stage: string; elapsed: number; draft?: string } | null>(null);
  // We just posted a mention to an online agent: show the wheel *immediately* (optimistically) until
  // the agent publishes a real stage, the reply lands, or we time out — so there's no dead pause
  // between hitting send and the wheel appearing. `baseCount` is the thread size right after our
  // message, so a reply (count grows) clears it.
  let pending = $state<{ since: number; baseCount: number } | null>(null);
  // Which assistants are alive right now (by `@name`) — feeds the offline warning, and the `@`-picker.
  let agentsOnline = $state<string[]>([]);

  // The note's current OPEN proposal (its PR), surfaced inside the discussion so the conversation and
  // the PR are one view — a proposal has no separate discussion of its own. Refreshed when the
  // discussion opens, on each poll (the agent creates/refines it asynchronously), and after
  // accept/reject clears it.
  let noteProposal = $state<string | null>(null);
  async function refreshProposal() {
    if (!note?.id) {
      noteProposal = null;
      return;
    }
    try {
      noteProposal = await ipcProposalFor(note.id);
    } catch {
      /* transient — keep whatever we had */
    }
  }

  // Accepting a proposal MERGES it into this note, so the note's body on disk just changed — but the
  // open panel is still showing the pre-accept text. Without this the user has to close and reopen the
  // note to see the accepted change (reported on the phone). `refreshProposal` alone only clears the PR
  // chip; here we also reload the body so the read view repaints (the render `$effect` keys on
  // `note.body`), refresh the discussion (the merge is new activity and the proposal note is now
  // merged/declined), and signal the parent like a save does so cards/feeds update too.
  async function onProposalAccepted() {
    await refreshProposal();
    const cur = note?.id;
    if (cur) {
      const fresh = await getNote(cur).catch(() => null);
      if (fresh) {
        loaded++;
        note = fresh; // reactive → the read-view effect re-renders the merged body
        if (!editing) {
          // Don't clobber an in-progress edit; a reviewer usually accepts from the discussion, not
          // mid-edit, but guard anyway.
          draft = fresh.body;
          base = fresh.version;
        }
      }
    }
    void loadThread();
    reportSaved();
  }

  // Rejecting never touches the note body (main is untouched), so no reload — just clear the chip and
  // refresh the discussion so the now-declined proposal record shows.
  async function onProposalRejected() {
    await refreshProposal();
    void loadThread();
  }
  // The vault's git collaborators — everyone (human or agent) who has posted in a discussion. Fetched
  // when the discussion opens, so `@` can suggest people and agents you can address here even when no
  // agent is running right now. (The owner: `@` should list the git users you can discuss with.)
  let collaborators = $state<string[]>([]);
  // Everyone the `@`-picker offers: live agents first, then the vault's collaborators, de-duplicated.
  let mentionCandidates = $derived([...new Set([...agentsOnline, ...collaborators])]);
  // The `@`-mention picker: open while the caret sits on an `@token`, listing matching live agents.
  // `at` is the index of the `@` in the draft, so a pick can replace exactly the token.
  let atMenu = $state<{
    open: boolean;
    query: string;
    results: string[];
    index: number;
    at: number;
  }>({
    open: false,
    query: '',
    results: [],
    index: 0,
    at: 0,
  });
  // A gentle notice under the composer — e.g. you addressed an assistant that isn't running.
  let agentNotice = $state<string | null>(null);
  /// The same message, addressed to the assistant that *is* on this device — offered when the one it
  /// named lives on another (owner, 2026-10-18: `@qwen3-vl-4b /transcribe` on a phone, whose own
  /// assistant was running under another name, and a message blaming memory).
  let askInstead = $state<{ name: string; body: string } | null>(null);

  // The compose textarea, so a tapped command chip can return focus for typing the question.
  let discInputEl = $state<HTMLTextAreaElement | null>(null);

  // While a discussion is open, poll the agent's live status *and* refresh the thread — the agent's
  // reply arrives asynchronously a few seconds after the user asks, and its stage updates in
  // between. One cheap poll does both: it shows the wheel with the current stage, and it picks up
  // the reply the moment it lands (and clears the wheel). Torn down when the discussion closes or
  // the note changes, so nothing polls in the background.
  /// Was the agent working on the previous tick? Used to refresh the proposal on the *edge*
  /// rather than on every tick — see below. Plain `let`: nothing renders it.
  let agentWasActive = false;

  async function pollAgent() {
    if (!note) return;
    // Refresh who's online (for the picker + offline warning) alongside the activity poll.
    ipcOnlineAgents().then((names) => (agentsOnline = names));
    let a;
    try {
      a = await ipcAgentActivity(note.id);
    } catch {
      a = { active: false } as const;
    }
    // **`proposal_for` is refreshed on an edge, never on every tick.** It used to run
    // unconditionally right here, and it is not cheap: `open_proposal_for` calls `proposals()`,
    // whose filter carries no `Text` predicate, so the server falls back to `load_all()` — every
    // note in every vault, hydrated — and then opens a libgit2 handle per candidate. At a 1.5 s
    // interval that is 40 full-corpus scans a minute, for as long as any discussion is open, each
    // one parking the phone's UI thread. A proposal only appears or changes when a turn starts or
    // a reply lands, so those are the moments worth asking at.
    //
    // **The edge is "a turn is in flight", not `a.active`, and that distinction is the phone.**
    // `agent_activity_poll` is `fm-serve`'s own bookkeeping and does not exist in the core
    // dispatcher, so the Android shell answers a flat `{"active": false}` — meaning `a.active` is
    // *never* true there. Keying the refresh on it alone left the phone's proposals appearing only
    // when a reply happened to change the thread count, which an adversarial review caught before
    // it shipped. `pending`/`agentWorking` are set locally by this frontend when the user asks,
    // so they work identically on both platforms; `a.active` refines them when a backend can say.
    const busy = a.active || agentWorking !== null || pending !== null;
    if (busy !== agentWasActive) void refreshProposal(); // both edges: a turn began, or it ended
    agentWasActive = busy;
    // Reload the thread whenever anything might have changed (agent active, we were working, or we're
    // waiting on a reply), so a landed reply both shows *and* clears the wheel.
    if (a.active || agentWorking !== null || pending !== null) {
      try {
        const t = await ipcThread(note.id);
        if (t.count !== discCount || t.messages.at(-1)?.id !== discMessages.at(-1)?.id) {
          discMessages = t.messages;
          discCount = t.count;
          void refreshProposal(); // a reply landed — the other moment a PR can have moved
        }
      } catch {
        /* transient — the next poll retries */
      }
    }
    if (a.active) {
      // A real stage from the agent supersedes the optimistic wheel.
      agentWorking = { stage: a.stage ?? 'working', elapsed: a.elapsed_secs ?? 0, draft: a.draft };
      pending = null;
    } else if (pending) {
      // Still waiting for the agent to pick up: a reply landed (count grew) or it's been too long → done.
      if (discCount > pending.baseCount || Date.now() - pending.since > 180000) {
        pending = null;
        agentWorking = null;
      } else {
        agentWorking = {
          stage: 'thinking',
          elapsed: Math.floor((Date.now() - pending.since) / 1000),
        };
      }
    } else {
      agentWorking = null;
    }
  }

  $effect(() => {
    // Runs for **any** open discussion — a first-class discussion note AND an ordinary note's comment
    // thread (which is not `isDiscussion` but still has a reply box + @-picker). Gating on
    // `isDiscussion` was the bug: in a note's comment thread the poll never started, so the picker's
    // agent/collaborator data was never fetched and `@` showed nothing.
    // `noteId`, not `note?.id` — the memo, for the same reason as the two effects above. Reading
    // `note` here subscribed this effect to the whole signal, so **every autosave tore the poll
    // down and rebuilt it**, and the teardown clears `agentWorking`/`pending` — i.e. typing in a
    // note while an agent was working wiped the progress wheel every 500 ms.
    if (!(discOpen && noteId)) return;
    // Who can be @-mentioned here — the vault's collaborators (git authors of every discussion),
    // fetched once when it opens. Unioned with the live agents in `mentionCandidates`. Best-effort:
    // a git-less or empty vault just leaves the picker to the online agents.
    void ipcDiscussions()
      .then((ds) => {
        const names = new Set<string>();
        // Every collaborator who has posted in the vault — humans AND agents, current or past. None
        // are forgotten; the ones you can chat with *right now* are marked active in the picker (a
        // green dot) vs. inactive (red), from the live `agentsOnline` list.
        // Every assistant is offered once, as Myrme — whichever device or model signed what it
        // wrote; `@Myrme` is answered by the device it is written on (2026-10-18).
        for (const d of ds)
          for (const p of d.participants ?? [])
            if (p.email?.endsWith(AGENT_DOMAIN)) names.add(MYRME);
            else if (p.name) names.add(p.name);
        collaborators = [...names];
      })
      .catch(() => {});

    // **A self-rescheduling timeout, not a fixed interval, so the beat matches the stakes.**
    //
    // 1.5 s is right while an agent turn is in flight — that is a progress wheel, and a stale one
    // is worse than none. It is wrong when nothing is happening, which is nearly always: an open
    // discussion with an idle agent was costing two blocking IPC round trips every 1.5 s, on a
    // battery device, indefinitely.
    //
    // `setInterval` cannot express that, because the delay is fixed at creation. A timeout that
    // reschedules itself *after* the poll resolves also stops ticks from stacking up behind a slow
    // one — which on Android, where each round trip parks the JS thread, is how a poll turns into
    // a permanent freeze. The two numbers live in `pollBeat.ts`, where they are testable without
    // a clock.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    // **`beat()` must not be called while this effect body is running.**
    //
    // It reads `agentWorking` and `pending`, and a read during the effect's synchronous execution
    // *subscribes the effect to them*. Since `pollAgent` writes both, the effect then re-ran on
    // every poll — and its cleanup sets `agentWorking = null; pending = null`, which writes them
    // again. A feedback loop that also wiped the progress wheel it exists to drive.
    //
    // The first delay is therefore a plain constant, and every later one is computed inside
    // `tick`, which runs from a timer — outside any tracking context, so those reads subscribe to
    // nothing. `POLL_BUSY_MS` for the first tick because a discussion that was just opened is the
    // case most likely to have something in flight.
    const tick = async () => {
      await pollAgent();
      if (!stopped) timer = setTimeout(tick, beatMs(agentWorking !== null || pending !== null));
    };
    timer = setTimeout(tick, POLL_BUSY_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
      agentWasActive = false;
      agentWorking = null;
      pending = null;
    };
  });

  async function toggleDiscussion() {
    discOpen = !discOpen;
    if (discOpen) {
      replyTo = note?.id ?? '';
      await loadThread();
      void refreshProposal(); // show this note's PR straight away, not only on the next poll tick
    }
  }

  // A discussion opens straight onto its conversation: the thread is shown and fetched as soon as
  // the note loads, never collapsed. A plain note starts collapsed (and this also clears a prior
  // discussion's open state when the pane switches notes). Runs on note-**change**, not on toggle.
  //
  // **It reads `noteId`, the memo, and that is load-bearing.** Reading `note?.id` here subscribed
  // it to the whole `note` signal, which `save()` reassigns on every autosave — so on an ordinary
  // note the `else` branch fired mid-typing and set `discOpen = false`, silently closing a comment
  // thread the user had opened (and tearing down the poll effect above with it). Two more
  // full-corpus scans per keystroke-pause on a discussion, and a disappearing thread on everything
  // else. See `noteId`.
  $effect(() => {
    const id = noteId;
    noteProposal = null; // never carry another note's PR across a pane switch
    if (isDiscussion && id) {
      discOpen = true;
      replyTo = id;
      void loadThread();
      void refreshProposal();
    } else if (!isDiscussion) {
      discOpen = false;
    }
  });

  // Rename a discussion. Its title is the at-a-glance label in the Discussions view, and a
  // discussion has no edit mode (its body is the thread), so it is set here directly.
  async function renameDiscussion(title: string) {
    if (!note) return;
    try {
      await setPropertyUndoable(note.id, 'title', title, `renamed “${noteName(note)}”`);
      note = { ...note, title: title || null };
      reportSaved();
    } catch (e) {
      discError = String(e);
    }
  }

  function startReply(id: string) {
    replyTo = id;
    discError = null;
  }

  // Names the draft addresses with `@` (allowing the `.`/`-` in model names like `lfm2.5-230m`).
  function mentionedNames(text: string): string[] {
    return [...text.matchAll(/@([\w.-]+)/g)].map((m) => m[1]);
  }

  async function sendReply() {
    const body = replyDraft.trim();
    if (!note || !body || discBusy) return;
    discBusy = true;
    discError = null;
    atMenu = { ...atMenu, open: false };
    // If the message calls an assistant that isn't running, say so — a mention posted while it's off
    // won't be answered (it only picks up messages that arrive while it watches). Never block sending.
    // Check presence *fresh at send time*: the polled `agentsOnline` starts empty and only fills on
    // the next 1.5s tick, so relying on it would falsely warn "not running" for the first second after
    // opening a discussion. A mention only matters when the message actually addresses a name.
    const mentioned = mentionedNames(body);
    let offline: string[] = [];
    let here: string[] = [];
    if (mentioned.length) {
      here = await ipcOnlineAgents();
      // Myrme answers to its own name, to `Myrme·<this device>`, and to the model it runs.
      const model = here.length
        ? await agentStatus()
            .then((st) => st.model ?? null)
            .catch(() => null)
        : null;
      const answers = (n: string) => {
        const name = n.toLowerCase();
        return (
          here.some((h) => h.toLowerCase() === name) ||
          (here.length > 0 && name.replace(/[·_-]/, '-') === `myrme-${thisDevice()}`) ||
          (!!model && name === model.toLowerCase())
        );
      };
      offline = mentioned.filter((n) => !answers(n));
    }
    try {
      // The target is the message being answered, or the note itself. Replying to a message
      // re-roots server-side, so this cannot create a thread nothing can reach.
      await ipcReply(replyTo || note.id, body);
      replyDraft = '';
      replyTo = note.id;
      // **"Turn it on in Settings" is wrong advice when it is already on.** The model can be
      // refused *after* the switch — `preflight::admit` will not start one this machine has no
      // room for — so the row reads On while nothing answers, and telling the user to turn on a
      // thing that is on is a loop they cannot leave. Ask which case this is, once, and only when
      // a mention actually went unanswered.
      agentNotice = null;
      askInstead = null;
      if (offline.length && here.length) {
        // **Another assistant is running here, under its own name.** The one asked for is not on
        // this device — usually a name written on another (a computer's model, in a note that synced
        // to the phone). Nothing is wrong with memory; say so, and offer the one that is here.
        agentNotice = `“@${offline[0]}” isn’t on this device, so it won’t answer here. Ask “@${here[0]}” — the assistant on every device.`;
        const at = body.toLowerCase().indexOf(`@${offline[0].toLowerCase()}`);
        askInstead = {
          name: here[0],
          body:
            at === -1
              ? `@${here[0]} ${body}`
              : `${body.slice(0, at)}@${here[0]}${body.slice(at + offline[0].length + 1)}`,
        };
      } else if (offline.length) {
        const enabled = await agentStatus()
          .then((st) => st.enabled)
          .catch(() => false); // unknown → the older, safer sentence
        agentNotice = enabled
          ? `The assistant is switched on but did not start on this device — most often there is not enough free memory for it right now. Close a few applications and ask again, or choose a smaller model in Settings.`
          : `“@${offline[0]}” isn’t running, so it won’t answer. Turn the assistant on in Settings, then ask again.`;
      }
      await loadThread();
      // Addressed a running assistant → show the working wheel at once, no dead pause before the
      // agent picks it up (poll takes over with the real stages, and the reply clears it).
      if (mentioned.length && offline.length === 0) {
        pending = { since: Date.now(), baseCount: discCount };
        agentWorking = { stage: 'thinking', elapsed: 0 };
      }
      // A message is a file write like any other, so it rides the same signal the editor
      // uses — which is what schedules the debounced commit. No second path.
      reportSaved();
    } catch (e) {
      discError = String(e);
    } finally {
      discBusy = false;
    }
  }

  // Open/refresh the @-picker when the caret sits just after an `@token`, listing live agents.
  function onReplyInput(e: Event) {
    agentNotice = null;
    const ta = e.target as HTMLTextAreaElement;
    const caret = ta.selectionStart ?? replyDraft.length;
    const m = replyDraft.slice(0, caret).match(/@([\w.-]*)$/);
    if (m && mentionCandidates.length) {
      const q = m[1].toLowerCase();
      const results = mentionCandidates.filter((n) => n.toLowerCase().startsWith(q));
      atMenu = {
        open: results.length > 0,
        query: m[1],
        results,
        index: 0,
        at: caret - m[0].length,
      };
    } else if (atMenu.open) {
      atMenu = { ...atMenu, open: false };
    }
  }

  // Replace the `@token` under the caret with the chosen `@name ` and close the picker.
  function chooseAtMention(name: string) {
    const before = replyDraft.slice(0, atMenu.at);
    const after = replyDraft.slice(atMenu.at + 1 + atMenu.query.length);
    replyDraft = `${before}@${name} ${after}`;
    atMenu = { ...atMenu, open: false };
  }

  // Tapping a command chip inserts the slash-command, ensuring the message addresses an assistant
  // (a live agent if any, else the most recent collaborator) so it reaches one, then keeps focus so
  // the user types the question next. The string transform is the tested `withCommand` helper; typing
  // the command still works too.
  function insertCommand(cmd: string) {
    // Never someone else's name: a command is for the assistant, Myrme, whether or not it has
    // come up yet (the send path says so if it has not).
    replyDraft = withCommand(replyDraft, cmd, agentsOnline[0] ?? MYRME);
    discInputEl?.focus();
  }

  // Transcribe this audio artifact: compose `@agent /transcribe <ref>` and send it to the note's
  // discussion. The assistant reads the blob's bytes, runs whisper, and proposes the transcript as an
  // addition to this note (the same PR cycle as /research). Insertion-only — the audio is untouched.
  // Audio→transcript is not a per-note button (kept lean): it is the `/transcribe` command chip, typed
  // or tapped in the discussion like `/research`. A bare `@name /transcribe` transcribes every audio
  // clip the note embeds that isn't already transcribed — the runner finds them, so the user never
  // touches a content hash.

  function onReplyKeydown(e: KeyboardEvent) {
    if (atMenu.open && atMenu.results.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        atMenu = { ...atMenu, index: (atMenu.index + 1) % atMenu.results.length };
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        atMenu = {
          ...atMenu,
          index: (atMenu.index - 1 + atMenu.results.length) % atMenu.results.length,
        };
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        chooseAtMention(atMenu.results[atMenu.index]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        atMenu = { ...atMenu, open: false };
        return;
      }
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void sendReply();
    }
  }
  let boardTheme: 'dark' | 'light' = $derived(
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  );

  // The canvas persists the same way the textarea does: write the body bytes.
  async function saveBoard(json: string) {
    if (!note) return;
    const id = note.id;
    try {
      // Through the same queue as typing (`writeBody`): two board saves a moment apart raced exactly
      // as two autosaves did, and here the loser reloads the scene and drops the latest strokes.
      if ((await writeBody(id, json)) === null || note?.id !== id) return;
      note = { ...note, body: json };
      reportSaved();
    } catch (e) {
      if (note?.id !== id) return;
      // A canvas cannot show conflict markers, so a board says what happened and reloads
      // rather than pretending to merge. `scene.rs` already merged the two scenes on the
      // way in — what is being refused here is only this stale re-serialization of it.
      if (String(e).includes('changed on disk')) {
        const fresh = await getNote(id).catch(() => null);
        if (fresh && note?.id === id) {
          loaded++;
          note = fresh;
          // `version` (the body hash), not `updated` — see `onSaveRejected`. A board has no
          // markers to show the damage with, so getting this wrong just refused every later
          // save forever.
          base = fresh.version;
        }
        error =
          'This board changed while you had it open — the merged version has been ' +
          'reloaded. Any strokes from the last few seconds may need redrawing.';
      } else {
        error = String(e);
      }
    }
  }

  /** A property's name as a person says it, for the undo menu's label. */
  function propWord(key: string): string {
    const words: Record<string, string> = {
      status: 'the status',
      due: 'the due date',
      start: 'the start',
      tags: 'the tags',
      title: 'the title',
      location: 'the place',
      hard: 'the deadline kind',
    };
    return words[key] ?? `“${key}”`;
  }

  // Write one property via the existing set_property command, then reflect it in
  // the local note so the header/pills update without a refetch.
  // ---- Placing and handing off (`workspace-design` §13.4, §13.6) ----
  /** What goes out: the selection, else the note's text. */
  function outText(): string {
    const sel = String(getSelection() ?? '').trim();
    return (sel || note?.body || '').slice(0, 6000);
  }
  /** A service's page, opened beside in formicaria's browser, elsewhere in a new tab. */
  function openOutside(url: string) {
    if (bridged()) bridgeUp({ up: 'open-beside', url });
    else window.open(url, '_blank', 'noopener');
  }
  /** Android's share sheet on the phone (the shell's `__fmShare.out`); a copy elsewhere. */
  function shareOut(subject: string, text: string) {
    const out = (globalThis as { __fmShare?: { out?(t: string, s: string): void } }).__fmShare?.out;
    if (out) return out(text, subject);
    void navigator.clipboard?.writeText(text);
    toast.now = { text: 'Copied' };
  }
  function download(name: string, text: string, type: string) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function setProp(key: string, value: string) {
    if (!note) return;
    try {
      await setPropertyUndoable(
        note.id,
        key,
        value,
        `changed ${propWord(key)} of “${noteName(note)}”`,
      );
      applyLocal(key, value);
      if (key === 'title' && note) ontitle?.(noteName({ ...note, title: value || null }));
      reportSaved();
      error = null;
    } catch (e) {
      error = String(e);
    }
  }
  // **A paper's citation, back out.** Built server-side (`commands::paper_bibtex`) so the format
  // has one implementation and its round trip with the parser is tested — a second copy in
  // TypeScript would drift. Offered only where it means something: a note tagged `paper`.
  let copiedBibtex = $state(false);
  const isPaper = $derived(!!note?.tags?.includes('paper'));
  // `navigator.clipboard` is undefined outside a secure context — which is exactly the paired
  // tablet reached over `http://<lan-ip>`, the case `record.ts` already learned and wrote a plain
  // sentence for. Offering the button there and answering with a raw `TypeError` is the failure
  // *A feature the app cannot deliver must not offer itself* is about, so the capability is checked
  // where the button is *drawn*, not only where it is pressed.
  const clipboardAvailable = $derived(
    typeof navigator !== 'undefined' && !!navigator.clipboard?.writeText,
  );
  async function copyBibtex() {
    if (!note) return;
    try {
      const text = await paperBibtex(note.id);
      if (!navigator.clipboard?.writeText) {
        throw new Error(
          "copying needs a secure context — open the app on localhost, or use the note's own fields",
        );
      }
      await navigator.clipboard.writeText(text);
      copiedBibtex = true;
      setTimeout(() => (copiedBibtex = false), 1500);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  // Text fields debounce so a burst of typing isn't one write per keystroke.
  function setPropDebounced(key: string, value: string) {
    clearTimeout(propTimers[key]);
    propTimers[key] = setTimeout(() => setProp(key, value), 400);
  }

  // Write a start/due from its date+time pair. Clearing the DATE clears the whole
  // property (and drops the now-orphaned time), because a time with no day isn't
  // a point on any calendar.
  function setStamp(key: 'start' | 'due') {
    const day = key === 'start' ? pStart : pDue;
    const time = key === 'start' ? pStartTime : pDueTime;
    if (!day) {
      if (key === 'start') pStartTime = '';
      else pDueTime = '';
    }
    void setProp(key, toStamp(day, time));
  }
  function applyLocal(key: string, value: string) {
    if (!note) return;
    if (key === 'title') note = { ...note, title: value || null };
    else if (key === 'status') note = { ...note, status: value || null };
    else if (key === 'due') note = { ...note, due: value || null };
    else if (key === 'start') note = { ...note, start: value || null };
    else if (key === 'hard') note = { ...note, hard: value === 'true' };
    else if (key === 'tags')
      note = { ...note, tags: value ? value.split(/[,\s]+/).filter(Boolean) : [] };
  }

  async function toggleEdit() {
    // A board's body is the canvas scene (autosaved by Whiteboard); the textarea
    // `draft` is stale for it, so flushing it here would clobber the drawing.
    // Leaving edit mode flushes the textarea — **only when there is something to flush.** Since
    // 2026-09-11 editing also ends by switching windows or pressing Back, so an unconditional write
    // here rewrote an unchanged note on every switch: `updated` moved, the byline said "just now", and
    // the next auto-commit recorded a frontmatter change nobody made. `saved` is the same signal
    // `flushPendingSave` already trusts.
    if (editing && !isBoard && !saved) await save();
    if (editing) {
      readAt = placeInEditor() ?? editorAt;
      editorAt = null;
      if (note) keepLine(note.id, null);
    }
    editing = !editing;
  }

  /// **Closing the editor keeps the reader's place** (the owner, 2026-12-15: going to a web page and
  /// back, the note *"is not visualized where it was but it restarts from the top"*). The editor
  /// scrolls itself inside a pane kept at its top (`openEditor`), so the reading view drawn when it
  /// closes — by leaving the window, Escape, the title — used to open at the note's start. Now the
  /// line in the middle of what the editor showed is found again by its words (`lineQuote`,
  /// `findQuote`, as a link to a place is) and put in the middle of the reading view: the reverse of
  /// `openEditor`, which centres the caret. It is noted as the editor scrolls (`editorAt`), because
  /// leaving the window hides it before it closes, and nothing hidden can be measured.
  ///
  /// `part`: how far down the text the line is, for when its words are not found (changed since, or
  /// drawn as something else): near is better than the top.
  type Line = Quote & { part: number };
  let readAt: Line | null = null;
  let editorAt: Line | null = null;
  let placeTimer: ReturnType<typeof setTimeout> | undefined;
  /** The words of the line in the middle of what the editor shows; `null` when it shows nothing
   *  measurable (hidden, or no layout). */
  function placeInEditor(): Line | null {
    const ed = editorEl;
    if (!ed || !editing) return null;
    const b = ed.box();
    if (!b.height) return null;
    const text = ed.text();
    const mid = (Math.max(b.top, 0) + Math.min(b.bottom, innerHeight)) / 2;
    const starts = [0];
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    const from = ed.lineAt(mid);
    const lo = Math.max(0, starts.filter((at) => at <= from).length - 1);
    // The nearest line with words in it, below first: a blank line or a rule cannot be found again.
    for (let k = 0; k < starts.length; k++)
      for (const i of k ? [lo + k, lo - k] : [lo]) {
        if (i < 0 || i >= starts.length) continue;
        const q = lineQuote(text.slice(starts[i], (starts[i + 1] ?? text.length + 1) - 1));
        if (q) return { ...q, part: i / starts.length };
      }
    return null;
  }
  function notePlace(wait = 200) {
    clearTimeout(placeTimer);
    const take = () => {
      const q = placeInEditor();
      if (!q) return;
      editorAt = q;
      // Kept for the tab too: it may be unloaded, or loaded again, while this is being written.
      if (note) keepLine(note.id, q);
    };
    if (wait) placeTimer = setTimeout(take, wait);
    else take();
  }
  // Writing in the line changes the words it is found by.
  $effect(() => {
    void draft;
    if (editing) untrack(() => notePlace());
  });
  /** Put `readAt` in the middle of the reading view, once the view is drawn and on the screen. */
  function showPlace() {
    const el = content;
    if (!readAt || editing || !el || !el.getClientRects().length) return;
    const r = findQuote(el, readAt);
    const part = readAt.part;
    readAt = null;
    if (note) keepLine(note.id, null);
    if (r) r.startContainer.parentElement?.scrollIntoView?.({ block: 'center' });
    else {
      const box = scrollerOf(el);
      if (box) box.scrollTop = part * box.scrollHeight - box.clientHeight / 2;
    }
  }
  // A window hidden while its editor closed: the place is shown when it is in front again.
  $effect(() => {
    if (hidden) return;
    untrack(() => readAt && requestAnimationFrame(showPlace));
  });

  // **Leaving a note puts the pen down** (2026-09-11). There is no Done button: editing ends when you
  // tap the title, press Escape or Ctrl+S — or leave the note. Closing its window unmounts it; the
  // effects below cover switching to another window and the phone's Back. Saving is automatic
  // throughout, so none of these can lose work.
  //
  // Back works the way the full-screen board already does: entering the editor pushes a history entry,
  // and popping it (`onPopState`) ends editing. Each note tags its entry, so Back ends the editing of
  // the note whose entry it popped and no other; and leaving the editor any other way takes the entry
  // back only while it is still on top, never popping someone else's.
  const editToken = `edit-${Math.random().toString(36).slice(2)}`;
  let editHistory = false;
  // The text as it was when editing began — one finished session is one undoable step.
  let editStart: string | null = null;
  $effect(() => {
    const on = editing;
    untrack(() => {
      if (on && editStart === null && note && !isBoard) editStart = note.body;
      if (!on && editStart !== null) {
        if (note && editStart !== draft)
          recordTextEdit(note.id, noteName(note) ?? 'a note', editStart, draft);
        editStart = null;
      }
      if (on && !editHistory) {
        nav.pushOwn({ fmEditing: editToken });
        editHistory = true;
      } else if (!on && editHistory) {
        editHistory = false;
        nav.backIfTop('fmEditing', editToken);
      }
    });
  });
  // Switching to another window hides this one (one at a time) without unmounting it.
  $effect(() => {
    if (!hidden) return;
    untrack(() => {
      if (editing) void toggleEdit();
      // Nor does it keep its ＋ window open, to be found still open on coming back.
      optionsOpen = false;
      captureOpen = false;
    });
  });
  // A note closed while editing leaves its entry behind; take it back if it is still on top.
  onDestroy(() => {
    if (editHistory) nav.backIfTop('fmEditing', editToken);
  });

  /// **Add media works from reading too** — it opens the editor with the caret at the end first,
  /// because every capture inserts at the caret.
  async function addMedia(run: () => unknown) {
    optionsOpen = false;
    captureOpen = false;
    if (!editing) await openEditor(draft.length);
    await run();
  }

  // Leaving the editor should feel like putting the pen down, not hunting for a "Done" button:
  // clicking the header chrome — the title and the note's identity line — flushes the draft and
  // drops back to the read view, the same as Ctrl+S or Escape. An intuitive trigger beats an
  // explicit command. Only the header's ＋ and its window keep their meaning; everything else in the
  // header — the title, which is now nearly all of it — is "done".
  function onHeaderClick(e: MouseEvent) {
    if (!editing) return;
    if (
      (e.target as HTMLElement | null)?.closest(
        'button, input, a, select, .options-window, .recording',
      )
    ) {
      return;
    }
    void toggleEdit();
  }

  /**
   * Which source offset did the click land on? The reading view is rendered HTML and carries no
   * source positions (see locate.ts), so the word under the pointer is found in the rendered text,
   * counted — "the third `lambda`" — and the same occurrence is found in the source.
   *
   * The double-click this replaced read the word from the selection the gesture had just made. A
   * single click selects nothing, so the browser is asked what text sits at that point instead.
   *
   * Must run *before* `editing` flips: the swap destroys the rendered DOM this reads. Falls back
   * to the end of the note — a click on the space under a short note, an engine with neither API
   * (jsdom), or a word the source spells differently.
   */
  function offsetAtPoint(x: number, y: number): number {
    if (!content) return draft.length;
    type Caret = { offsetNode: Node; offset: number } | null;
    const doc = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => Caret;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    let node: Node | null = null;
    let at = 0;
    const pos = doc.caretPositionFromPoint?.(x, y);
    if (pos) {
      node = pos.offsetNode;
      at = pos.offset;
    } else {
      const r = doc.caretRangeFromPoint?.(x, y);
      if (r) {
        node = r.startContainer;
        at = r.startOffset;
      }
    }
    if (!node || node.nodeType !== Node.TEXT_NODE || !content.contains(node)) return draft.length;
    // The word at the point: letters and digits only, which is what the source is sure to share
    // with the rendered text (punctuation beside a word may be Markdown that rendering removed).
    const text = node.textContent ?? '';
    const wordy = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
    let end = at;
    while (end > 0 && !wordy(text[end - 1]) && !wordy(text[end])) end--; // on a gap: the word before
    let from = end;
    while (from > 0 && wordy(text[from - 1])) from--;
    let to = end;
    while (to < text.length && wordy(text[to])) to++;
    const word = text.slice(from, to);
    if (!word) return draft.length;
    const before = document.createRange();
    before.selectNodeContents(content);
    before.setEnd(node, from);
    const hit = nthIndexOf(draft, word, countOf(before.toString(), word));
    if (hit < 0) return draft.length;
    // **Never inside a reference.** The ordinal is a hint (see `locate.ts`), and a hint used as a
    // caret put an insertion five characters into an image's hash on a user's phone, corrupting
    // the note permanently. Snapping costs a caret that is occasionally a few words off; not
    // snapping costs the note.
    const within = Math.min(Math.max(at - from, 0), word.length);
    return outsideDestination(draft, hit + within);
  }

  /// Open the editor with the caret at `at`, **in the middle of what the person can see**.
  ///
  /// The owner's wording, after trying a version that kept the caret under the finger: *"the
  /// location of the cursor is correct. However, it should be centred in the user view."* A caret
  /// on the tapped line is right about *where in the text*; it says nothing about *where on the
  /// screen*, and the middle is where the eye goes when a page changes under it.
  ///
  /// **Two things scroll, and they swap.** The reading view has no scroll of its own: a long note
  /// scrolls the *pane*. The editor scrolls *itself*, inside a pane that should then be at rest. So
  /// the pane goes back to its top first; then the editor scrolls to the caret.
  ///
  /// **And the middle moves.** On a phone the keyboard opens a moment after the editor does and
  /// takes half its height, so the middle found here is not the middle a second later. For a short
  /// while after opening, each change in the keyboard re-centres (`revealCaret`); after that the
  /// caret is only moved when it would otherwise be out of sight, so nothing shifts under someone
  /// who is typing.
  async function openEditor(at?: number) {
    editing = true;
    await tick();
    if (paneEl) paneEl.scrollTop = 0;
    // `preventScroll`: focusing would otherwise let the browser scroll the pane to wherever it
    // thinks the field is, undoing the line above before the caret is even set.
    editorEl?.focus({ preventScroll: true });
    if (at === undefined || !editorEl) return;
    editorEl.select(at);
    editorEl.centre(at);
    settlingUntil = performance.now() + SETTLE_MS;
    notePlace();
  }

  /// How long after opening the editor a keyboard change still re-centres the caret. Long enough
  /// for a phone's keyboard to finish sliding in (it reports its height several times on the way),
  /// short enough that it is over before anyone has typed a word.
  const SETTLE_MS = 1500;
  let settlingUntil = 0;

  /// **Keep the line being written above the keyboard.** When the keyboard opens the editor gets
  /// shorter (`--app-h`), and a textarea does not scroll to its caret on a resize — only on typing — so
  /// the line you tapped stayed where it was, now behind the keyboard. Put it in the upper third of what
  /// is left. Only when the caret is out of sight: a caret already visible is not moved under you.
  function revealCaret() {
    const el = editorEl;
    if (!el || !el.hasFocus()) return;
    const settling = performance.now() < settlingUntil;
    // **A window that changed height is not a keyboard** (2026-12-18). On a computer the browser's
    // address row comes and goes with the tab in front, so every return to a note being written
    // resized it, and it was sent to its top, or to a caret the reader had scrolled away from.
    if (!settling && !keyboardInset() && !globalThis.matchMedia?.('(pointer: coarse)')?.matches)
      return;
    // Where the *pane* is what scrolls (the editor as tall as its text), the pane is not put back to
    // its top: the caret is brought into what the pane shows, and only when it is outside it.
    const text = paneEl?.querySelector('.cm-scroller');
    if (paneEl && text && text.scrollHeight <= text.clientHeight + 1 && text.clientHeight) {
      const at = el.caretBox(el.selection().to);
      const seen = paneEl.getBoundingClientRect();
      const out = at.top < seen.top || at.top + 2 * at.lineHeight > seen.bottom;
      if (settling || out) el.centre(el.selection().to);
      return;
    }
    // The pane first, for the reason `openEditor` gives: a caret that is "in view" inside an
    // editor that is itself scrolled off the screen is not in view. With the details form open
    // the editor is not at the pane's top, so there it is brought in by its nearest edge.
    if (paneEl && !detailsOpen) paneEl.scrollTop = 0;
    else el.intoView();
    // Just opened: the keyboard is still arriving, so centre in whatever is visible now. Later:
    // only when out of sight, which includes the last line of the box — a caret on the editor's
    // bottom edge is measured as inside it and read as hidden, against the keyboard with no line
    // below it. Either way it goes to the middle, so the two cases cannot disagree about where.
    el.reveal(el.selection().to, settling);
  }
  $effect(() => {
    if (!editing) return;
    const later = () => requestAnimationFrame(revealCaret);
    window.addEventListener(KEYBOARD_EVENT, later);
    window.visualViewport?.addEventListener('resize', later);
    return () => {
      window.removeEventListener(KEYBOARD_EVENT, later);
      window.visualViewport?.removeEventListener('resize', later);
    };
  });

  /// A link pressed in the editor that renders as you write. A note opens beside this one, as a
  /// chip does in the reading view; a web or mail address opens outside the app. Anything else
  /// (an attachment, an address of a kind this does not know) is left alone here: the reading
  /// view is where those are opened.
  function followLink(href: string) {
    const place = parsePlace(href);
    if (place) {
      if (place.quote) expectArrival(place.id, place.quote);
      return void onnavigate?.(place.id);
    }
    const other = /^note:([0-9A-Za-z]+)/.exec(href);
    if (other) return void onnavigate?.(other[1]);
    if (/^(https?:|mailto:)/i.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
  }

  /** Does the keyboard focus live in *this* pane? */
  const focused = () => !!paneEl?.contains(document.activeElement);

  // Every pane in the trail mounts this window listener, so a key press is heard
  // by all of them. When focus is inside *some* pane, only that pane may act —
  // otherwise Escape in pane 2's editor would also fire pane 1's close. With
  // focus outside every pane, they all act, which is the old behavior.
  function ownsKeys(): boolean {
    const active = document.activeElement as HTMLElement | null;
    return focused() || !active?.closest?.('.panel');
  }

  function onPaneKey(e: KeyboardEvent) {
    if (!ownsKeys()) return;
    // An Escape something else already answered (the search over the page) is not the note's.
    if (e.key === 'Escape' && e.defaultPrevented) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 's') {
      // The app owns Ctrl+S while a note is open — suppress the browser's own
      // "save page" dialog even in the read view, where there is nothing to flush.
      e.preventDefault();
      if (editing) void toggleEdit(); // flush, then back to the read view
      return;
    }
    if (e.key !== 'Escape') return;
    // While editing, Escape leaves the editor rather than closing the pane —
    // otherwise Ctrl+S is the only way out, which is a trap if you don't know it.
    // The 500 ms debounced autosave means nothing is lost either way. The slash
    // menu consumes Escape first (onEditorKeydown), so this never fights it.
    if (editing && !slash.open) {
      e.preventDefault();
      void toggleEdit();
      return;
    }
    onclose();
  }

  // Delete, confirmed. Removes the note file + index rows, then schedules the
  // git auto-commit of the removal and closes the panel (which refreshes the view).
  async function confirmDelete() {
    if (!note) return;
    try {
      await deleteUndoable(note.id, noteName(note) ?? 'a note');
      reportSaved();
      onclose();
    } catch (e) {
      error = String(e);
      confirmingDelete = false;
    }
  }

  // Delete one message from the discussion — a message IS a note, so this is the same `delete` the
  // note itself uses. Works in a first-class discussion AND an ordinary note's comment thread, and
  // leaves the host note itself untouched (you're removing the conversation, not the note). Two-click
  // guard against a stray tap; git keeps the history, so this is recoverable.
  let confirmingMsg = $state<string | null>(null);
  async function deleteMessage(id: string) {
    if (confirmingMsg !== id) {
      confirmingMsg = id;
      return;
    }
    confirmingMsg = null;
    try {
      await deleteNote(id);
      await loadThread();
    } catch (e) {
      discError = String(e);
    }
  }

  function flashNotice(msg: string) {
    notice = msg;
    setTimeout(() => (notice = null), 3000);
  }

  // A target was picked. Ask the backend whether that vault already holds a copy, then decide:
  // a plain first-time prose copy runs straight away (it leaks nothing and replaces nothing);
  // carrying the files OR replacing an existing copy first arms the warning-coloured confirm,
  // still fully reversible before it runs.
  async function requestCopy(target: string) {
    if (!note) return;
    let existing = false;
    try {
      existing = await copyStatus(note.id, target);
    } catch {
      /* if the check fails, fall through — the copy itself still reports what it replaced */
    }
    if (copyWithAssets || existing) copyConfirm = { vault: target, existing };
    else void doCopy(target);
  }

  // Copy this note into `target`. Restrictive by default (only the prose travels);
  // `copyWithAssets` opts in to carrying the files. Stash what it created so Undo can
  // recede it, and auto-dismiss the Undo strip after a while so it doesn't linger.
  async function doCopy(target: string) {
    if (!note) return;
    copyOpen = false;
    copyConfirm = null;
    error = null;
    try {
      const r = await copyNote(note.id, target, copyWithAssets);
      copyUndo = { id: r.meta.id, vault: target, blobs: r.new_blobs, replaced: r.replaced };
      clearTimeout(copyUndoTimer);
      copyUndoTimer = setTimeout(() => (copyUndo = null), 12000);
      reportSaved();
    } catch (e) {
      error = String(e);
    }
  }
  async function undoCopy() {
    const u = copyUndo;
    if (!u) return;
    copyUndo = null;
    clearTimeout(copyUndoTimer);
    try {
      await uncopyNote(u.id, u.vault, u.blobs);
      reportSaved();
    } catch (e) {
      error = String(e);
    }
  }
  onDestroy(() => clearTimeout(copyUndoTimer));
  onDestroy(() => clearTimeout(placeTimer));

  // ---- Editor: caret insert, drag-drop ingest, and the slash-menu ----
  async function insertAtCaret(text: string) {
    const el = editorEl;
    if (!el) return;
    const { from: start, to: end } = el.selection();
    draft = draft.slice(0, start) + text + draft.slice(end);
    onInput(); // schedule the debounced save
    await tick(); // let bind:value flush before moving the caret
    const pos = start + text.length;
    el.select(pos);
    el.focus();
  }

  /** Escape the label half of a Markdown link — the URL half is always a pure
   *  hash or ULID, so only this can break the syntax. */
  function escapeLabel(text: string): string {
    return text.replace(/\\/g, '\\\\').replace(/[[\]]/g, '\\$&');
  }

  // The Markdown reference for an ingested asset.
  function assetRef(meta: ObjectMeta): string {
    const hash = meta.assets[0]?.replace(/^sha256:/, '') ?? '';
    return `![${escapeLabel(meta.title ?? 'asset')}](asset:sha256-${hash})`;
  }

  // The Markdown reference for another note. Deliberately the same shape as
  // assetRef: an ordinary Markdown link on a custom scheme, so marked needs no
  // help and the raw file still reads as prose. The ULID (not the title) is the
  // target, so retitling the other note never breaks this link.
  function noteRef(meta: ObjectMeta): string {
    return `[${escapeLabel(meta.title ?? 'note')}](note:${meta.id})`;
  }

  /** Both kinds insert through the `/` menu; the type picks the syntax. */
  function refFor(meta: ObjectMeta): string {
    return meta.type === 'asset' ? assetRef(meta) : noteRef(meta);
  }

  // The embed form of a note reference — image syntax on the `note:` scheme, so the target renders
  // inline instead of as a chip (`resolveEmbeds` in render.ts). The title rides along as the alt so
  // a missing target still degrades to a labelled placeholder. Assets are already `![…](asset:…)`,
  // so an embed request on one is just its ordinary ref.
  function embedFor(meta: ObjectMeta): string {
    return meta.type === 'asset'
      ? assetRef(meta)
      : `![${escapeLabel(meta.title ?? 'note')}](note:${meta.id})`;
  }

  function onDragOver(e: DragEvent) {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  }
  // ── Capture from the device ────────────────────────────────────────────────────────────
  //
  // **Deliberately a plain `<input type="file">`, and no native code at all.** Android turns
  // `capture="environment"` into the system camera Intent and a bare `accept` into the system
  // picker, so the platform's own capture UI does the work and hands back a `File` — which is
  // exactly what `ingestFile` already takes. A Tauri plugin with a Kotlin `ActivityResultLauncher`
  // would reimplement, worse, what the WebView already brokers.
  //
  // wry 0.55.1 `src/android/kotlin/RustWebChromeClient.kt:272` implements `onShowFileChooser`,
  // including multi-select and the capture Intent — **but it opens the camera only if Android says
  // a camera app is there** (`resolveActivity`), and since Android 11 that answer is "none" unless
  // the manifest declares `<queries>` for it. Without that, "Take a photo" quietly opened the
  // gallery (owner, 2026-10-18). `ci/android-inject-service.sh` now declares it.
  //
  // And the permission works out in our favour. Its `isMediaCaptureSupported` reads:
  //
  //     hasPermissions(activity, CAMERA) || !hasDefinedPermission(activity, CAMERA)
  //
  // — satisfied when CAMERA is granted *or is not declared at all*. This app declares only
  // INTERNET, so capture goes straight to the system camera Intent, which owns its own
  // permissions. **Declaring CAMERA would make this worse**, not better: it would add a prompt
  // for something the camera app already asks about. So the manifest stays as it is.
  //
  // Screenshots are absent on purpose: Android's own screenshot is a hardware gesture that lands
  // in the gallery, and "Photo library" then inserts it. Building a second path for something the
  // OS does better is the kind of surface this project declines.
  const CAPTURE = [
    { label: 'Take a photo', accept: 'image/*', capture: 'environment' },
    { label: 'Record a video', accept: 'video/*', capture: 'environment' },
    // **Not "Record audio".** wry only treats `capture` as capture for `image/*` and `video/*`
    // (`RustWebChromeClient.kt:279-281`); anything else falls through to `showFilePicker`, so an
    // audio input opens a file browser no matter what `capture` says. Labelling it "Record"
    // promised a recorder and delivered a folder. In-app recording needs `getUserMedia` +
    // `MediaRecorder`, the RECORD_AUDIO permission, and wry's permission plumbing — a real piece
    // of work, and not one to imply is already done.
    { label: 'Choose an audio file', accept: 'audio/*', capture: '' },
    { label: 'From the library', accept: 'image/*,video/*', capture: '' },
    { label: 'Any file', accept: '', capture: '' },
  ] as const;

  let captureEl = $state<HTMLInputElement | undefined>(undefined);
  let captureOpen = $state(false);

  /// **A note's menus are levels** (2026-10-20): Back closes the one on top — the ＋ window, its
  /// Add media list, Copy to…, the delete confirm, the quick row's menus, the `/` and `@` menus, the
  /// colour and block menus, a callout or a table cell being changed — before it ends editing or
  /// leaves the note. Before, Back left the note and Copy to… and the delete confirm were found
  /// still open on coming back.
  const menu = (name: string, open: () => boolean, close: () => void) =>
    nav.level(() => `${name}:${editToken}`, open, close);
  menu(
    'note-options',
    () => optionsOpen,
    () => ((optionsOpen = false), (captureOpen = false)),
  );
  menu(
    'note-media',
    () => optionsOpen && captureOpen,
    () => (captureOpen = false),
  );
  menu(
    'note-copy',
    () => copyOpen,
    () => ((copyOpen = false), (copyConfirm = null)),
  );
  menu(
    'note-copy-confirm',
    () => copyConfirm !== null,
    () => (copyConfirm = null),
  );
  menu(
    'note-delete',
    () => confirmingDelete,
    () => (confirmingDelete = false),
  );
  menu(
    'quick-media',
    () => quickMedia,
    () => (quickMedia = false),
  );
  menu(
    'quick-text',
    () => quickText,
    () => (quickText = false),
  );
  menu(
    'colours',
    () => colorOpen,
    () => (colorOpen = false),
  );
  menu(
    'blocks',
    () => blockOpen,
    () => (blockOpen = false),
  );
  menu(
    'slash',
    () => slash.open,
    () => closeSlash(),
  );
  menu(
    'mention',
    () => atMenu.open,
    () => (atMenu = { ...atMenu, open: false }),
  );
  menu(
    'callout',
    () => calloutPick !== null,
    () => (calloutPick = null),
  );
  menu(
    'recall',
    () => recall,
    () => leaveRecall(),
  );
  menu(
    'mark',
    () => markPick !== null,
    () => (markPick = null),
  );
  menu(
    'cell',
    () => cellEdit !== null,
    () => (cellEdit = null),
  );

  /** Point the one hidden input at a source and open it. One element, reconfigured, so the
   *  browser never holds five pickers' worth of state. */
  function capture(kind: (typeof CAPTURE)[number]) {
    captureOpen = false;
    if (!captureEl) return;
    captureEl.accept = kind.accept;
    if (kind.capture) captureEl.setAttribute('capture', kind.capture);
    else captureEl.removeAttribute('capture');
    captureEl.value = ''; // so picking the same file twice still fires `change`
    captureEl.click();
  }

  /** The captured file, through exactly the path a dropped one takes. */
  async function onCaptured(e: Event) {
    const files = Array.from((e.target as HTMLInputElement).files ?? []);
    if (files.length) await ingestAll(files);
  }

  // In-app microphone recording. Device-general by construction: it uses only the standard web-audio
  // APIs (`record.ts`), so it runs in the browser build and the phone's WebView alike — wherever the
  // mic permission is granted. The finished clip is a WAV `File` that flows through `ingestAll`, the
  // SAME embed path as attach/drop, so a recorded clip and an attached one are indistinguishable
  // downstream — including that /transcribe turns either into a proposal. getUserMedia failing (denied,
  // no mic, or a WebView that blocks it) degrades to a plain message, never a broken editor.
  let recording = $state<Recording | null>(null);
  let recordSecs = $state(0);
  let recordTimer: ReturnType<typeof setInterval> | undefined;
  // **Dictation** (`decisions.md` 2026-10-18): the same recorder, but what was said is written at
  // the caret instead of the clip being added. The person's own words by their own action, so no
  // proposal; the clip is kept only when the words could not be written down — never lost.
  let dictating = $state(false); // this recording is a dictation
  let writingDown = $state(false); // the speech model is working on it

  function startDictation() {
    return startRecordingFlow(true);
  }

  async function startRecordingFlow(dictation = false) {
    captureOpen = false;
    error = null;
    try {
      recording = await startRecording();
      dictating = dictation;
      recordSecs = 0;
      recordTimer = setInterval(() => {
        recordSecs += 1;
        if (dictating && recordSecs >= DICTATION_SECS) void finishRecording();
      }, 1000);
    } catch (e) {
      recording = null;
      error = `Couldn't start recording — allow microphone access? (${e instanceof Error ? e.message : String(e)})`;
    }
  }

  function stopRecordTimer() {
    if (recordTimer) {
      clearInterval(recordTimer);
      recordTimer = undefined;
    }
  }

  async function finishRecording() {
    const rec = recording;
    if (!rec) return;
    recording = null;
    stopRecordTimer();
    let file: File;
    try {
      file = await rec.stop();
    } catch (e) {
      error = `Couldn't save the recording: ${e instanceof Error ? e.message : String(e)}`;
      return;
    }
    if (!dictating) {
      await ingestAll([file]); // ingest + embed at the caret, exactly like a dropped/attached file
      return;
    }
    dictating = false;
    writingDown = true;
    const { words, why } = await hear(file);
    writingDown = false;
    if (words) {
      // A space between these words and what is before the caret, unless a line or a space is.
      const before = draft.slice(0, editorEl?.selection().from ?? draft.length);
      await insertAtCaret((before && !/\s$/.test(before) ? ' ' : '') + words);
      flashNotice('Written down');
      return;
    }
    // **Never lost**: what could not be written down is kept as a recording in the note, where
    // `@Myrme /transcribe` (or `/recipe`) can still read it later.
    await ingestAll([file]);
    error = `${why} The recording is kept in the note.`;
  }

  function cancelRecording() {
    recording?.cancel();
    recording = null;
    dictating = false;
    stopRecordTimer();
  }

  onDestroy(cancelRecording); // never leave the mic hot if the panel closes mid-record

  async function onDrop(e: DragEvent) {
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    await ingestAll(files);
  }

  /** **What another app shared, and was put in this note** (`share.svelte.ts`): taken in at the
   *  end, through the same path as a drop, once the note is here. A note that cannot hold it (a
   *  board, a discussion) says so rather than keeping it waiting. */
  $effect(() => {
    const arriving = incoming.value;
    if (!arriving || !note || note.id !== arriving.noteId) return;
    incoming.value = null;
    if (isBoard || isDiscussion) {
      error =
        'A shared picture can only go into an ordinary note, not a whiteboard or a discussion.';
      return;
    }
    void untrack(() =>
      addMedia(async () => {
        editorEl?.select(draft.length);
        if (draft && !draft.endsWith('\n')) await insertAtCaret('\n');
        await ingestAll(arriving.files);
      }),
    );
  });

  /** **A picture on the clipboard is pasted like a dropped file** (the owner, 2026-10-20: a
   *  screenshot tool leaves it there, and Ctrl+V is the habit). Text is left to the editor. A
   *  clipboard picture comes named `image.png`, so it is named for when it was pasted instead. */
  async function onPaste(e: ClipboardEvent) {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    await ingestAll(files.map((f) => (/^image\.\w+$/i.test(f.name) ? pastedName(f) : f)));
  }

  function pastedName(f: File): File {
    // Named on the app's clock (2026-10-24); seconds are the same on every clock.
    const now = Date.now();
    const secs = String(new Date(now).getUTCSeconds()).padStart(2, '0');
    const when = `${dayOfInstant(now)} ${clockText(now).replace(':', '.')}.${secs}`;
    const ext = f.name.slice(f.name.lastIndexOf('.'));
    return new File([f], `Pasted image ${when}${ext}`, { type: f.type });
  }

  /** The editor draws a picture where its `![…](…)` is with the reading view's own renderer. */
  const drawEmbed = (el: HTMLElement, markdown: string) =>
    renderInto(el, markdown, resolveAsset, resolveNote, resolveEmbed);

  /** Ingest files and insert a reference for each at the caret — the one implementation shared
   *  by drag-drop and device capture, so a photo taken on a phone and a file dropped on a
   *  desktop cannot end up behaving differently. */
  async function ingestAll(files: File[]) {
    adding = true;
    error = null;
    const copied: string[] = [];
    try {
      for (const f of files) {
        // Into the vault of the note you dropped it on: an asset belongs to the same
        // audience as the note that references it. Dropping a PDF on a lab note and
        // having it land in your personal vault would put the bytes on the wrong side
        // of a boundary — and the note would still render it, so nothing would look
        // wrong.
        const meta = await ingestFile(f, note?.vault ?? '');
        await insertAtCaret(assetRef(meta) + '\n');
        copied.push(meta.title ?? f.name);
      }
      reportSaved();
      // The bytes are copied into the vault's blob store; the original file on
      // disk is untouched. Confirm that plainly, as the user asked.
      flashNotice(
        copied.length === 1
          ? `Copied ${copied[0]} into the vault`
          : `Copied ${copied.length} files into the vault`,
      );
    } catch (err) {
      error = String(err);
    } finally {
      adding = false;
    }
  }

  /** **The format keys other editors taught** (the owner, 2026-10-20), bound in Settings like
   *  every other key (`keys.ts`, `IN_NOTE`). They call the same function as the buttons, so a key
   *  and a button cannot disagree. Read at the press, so a rebind applies to a note already open.
   *  A binding without Ctrl or Alt is refused: here it would eat the letter it is bound to. */
  const FORMAT_MARKS: Record<string, [string, string, string]> = {
    bold: ['**', '**', 'bold'],
    italic: ['*', '*', 'italic'],
    code: ['`', '`', 'code'],
    highlight: ['==', '==', 'text'],
  };
  const keyFor = (cmd: Command) => {
    const b = loadKeys()[cmd];
    return chord(b) ? ` (${describeKey(b)})` : '';
  };

  function onEditorKeydown(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) {
      const bound = loadKeys();
      const cmd = [...IN_NOTE].find((c) => chord(bound[c]) && matches(e, bound[c]));
      if (cmd) {
        e.preventDefault();
        void wrapSel(...FORMAT_MARKS[cmd]);
        return;
      }
    }
    if (slash.open && e.key === 'Escape') {
      e.preventDefault();
      closeSlash();
      return;
    }
    const count = slashCount();
    if (!slash.open || !count) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      slash = { ...slash, active: (slash.active + 1) % count };
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      slash = {
        ...slash,
        active: (slash.active - 1 + count) % count,
      };
    } else if (e.key === 'Enter') {
      // Enter inserts a chip link; Shift+Enter inserts an inline embed. preventDefault stops the
      // textarea's own newline — but only while the menu is open (we returned early otherwise).
      // With `((`, Enter puts the highlight in as a quote.
      e.preventDefault();
      if (slash.mode === 'highlights') void chooseMark(slash.marks[slash.active]);
      else chooseSlash(slash.results[slash.active], e.shiftKey);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeSlash();
    }
  }

  // Detect a `/query` token at the caret (line-start or after whitespace); a
  // space dismisses. Debounced FTS on the query.
  function detectSlash() {
    const el = editorEl;
    if (!el) return closeSlash();
    const caret = el.selection().from;
    // **`[[` finds a note too** (`decisions.md` 2026-11-22, later): Obsidian's way, typed without
    // thinking by anyone who used it. On the same line, after a `[[` not yet closed; the name may hold
    // spaces, as titles do. The same finder and the same link as `/`.
    const line = draft.slice(draft.lastIndexOf('\n', caret - 1) + 1, caret);
    // **`((` finds a highlight** (`decisions.md` 2026-11-29): the same finder, on what was
    // highlighted while reading; Enter puts it in as a quote with a link back to its place.
    const paren = line.lastIndexOf('((');
    if (paren !== -1 && !line.slice(paren).includes('))')) {
      const from = caret - line.length + paren;
      const query = line.slice(paren + 2);
      if (query.length <= 80) {
        slash = { ...slash, open: true, from, query, active: 0, embed: false, mode: 'highlights' };
        void filterMarks();
        return;
      }
    }
    if (slash.mode === 'highlights') slash = { ...slash, mode: 'notes', marks: [] };
    const open = line.lastIndexOf('[[');
    if (open !== -1 && !line.slice(open).includes(']]')) {
      const from = caret - line.length + open;
      const query = line.slice(open + 2);
      if (query.length <= 80) {
        slash = { ...slash, open: true, from, query, active: 0, embed: false };
        clearTimeout(slashTimer);
        slashTimer = setTimeout(runSlashSearch, 150);
        return;
      }
    }
    let i = caret - 1;
    while (i >= 0 && !/\s/.test(draft[i]) && draft[i] !== '/') i--;
    if (i < 0 || draft[i] !== '/') return closeSlash();
    // A second `/` immediately before this one = embed mode (tap-friendly, no Shift). The token
    // starts at the first slash so both are replaced on insert; the query is what follows both.
    const embed = i - 1 >= 0 && draft[i - 1] === '/';
    const from = embed ? i - 1 : i;
    // The token must begin the line or follow whitespace — checking the char before the token, so
    // `https://` (the `//` follows a `:`) never triggers it.
    if (from !== 0 && !/\s/.test(draft[from - 1])) return closeSlash();
    const query = draft.slice(i + 1, caret);
    if (/\s/.test(query)) return closeSlash();
    slash = { ...slash, open: true, from, query, active: 0, embed };
    clearTimeout(slashTimer);
    slashTimer = setTimeout(runSlashSearch, 150);
  }

  // What the `/` menu opens against (`popup`): the `/` you typed, in viewport coordinates, so the menu
  // opens under what you are typing — or over it, where there is more room. Where there is no layout
  // engine (jsdom) the editor reports zeros and this is its corner — never a crash.
  function slashBox(): Box {
    const el = editorEl;
    if (!el) return { top: 0, bottom: 0, left: 0, right: 0 };
    const r = el.box();
    // **Touch: the top of the editor.** Below the caret is usually *behind the keyboard* on a phone, so
    // a menu anchored there opened where it could not be seen; the top of the textarea is above it.
    if (coarsePointer)
      return { top: r.top, bottom: r.top + 2, left: r.left + 2, right: r.left + 2 };
    const { top, left, lineHeight } = el.caretBox(slash.from);
    return { top, bottom: top + lineHeight, left, right: left };
  }

  async function runSlashSearch() {
    const q = slash.query.trim();
    try {
      // A bare `/` suggests your most recent notes — the overwhelmingly common
      // link target, and it makes the menu useful before you know what to type.
      // Typing switches to FTS across the whole vault, which (unlike `recent`)
      // still includes assets, so `/` remains the way to insert one.
      // The type decides the syntax at insert. Drop this note itself: a
      // self-reference is never what the `/` menu is for.
      const all = q ? await search(q) : await recent();
      slash = { ...slash, results: all.filter((n) => n.id !== id).slice(0, 8), active: 0 };
    } catch {
      slash = { ...slash, results: [] };
    }
  }
  function closeSlash() {
    if (slash.open) slash = { ...slash, open: false, results: [], marks: [], mode: 'notes' };
    allMarks = null;
    marksAsked = null;
  }

  /** The notes whose read view is on screen beside this one: their highlights come first. */
  function notesBeside(): string[] {
    return [...document.querySelectorAll<HTMLElement>('.read[data-note-id]')]
      .map((el) => el.dataset.noteId ?? '')
      .filter((n) => n && n !== id);
  }

  /** The highlights matching what follows `((`: every word typed, in the words or the note's name. */
  async function filterMarks() {
    if (!allMarks) {
      // Once per `((`: keystrokes arriving while it is asked wait for the same answer.
      marksAsked ??= highlights(notesBeside(), 200).then(
        (all) => all.filter((h) => h.note !== id),
        () => [],
      );
      const got = await marksAsked;
      if (!slash.open) return;
      allMarks = got;
    }
    if (slash.mode !== 'highlights') return;
    const words = slash.query.toLowerCase().split(/\s+/).filter(Boolean);
    const marks = allMarks
      .filter((h) => {
        const hay = `${h.text} ${h.title}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .slice(0, 8);
    slash = { ...slash, marks, active: Math.min(slash.active, Math.max(0, marks.length - 1)) };
  }

  /** Put the chosen highlight in as a quote with its source line, on lines of its own, in place of
   *  the `((…` typed. */
  async function chooseMark(h: Highlight | undefined) {
    const el = editorEl;
    if (!el || !h) return;
    const caret = el.selection().from;
    const block = quoteOf(h, appToday());
    let before = draft.slice(0, slash.from);
    let after = draft.slice(caret);
    if (after.startsWith('))')) after = after.slice(2);
    // On lines of its own: a blank line before and after, unless the text already has one.
    const lead =
      before === '' || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const trail =
      after === '' ? '\n' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
    before += lead;
    draft = before + block + trail + after;
    closeSlash();
    onInput();
    await tick();
    // The caret goes on past the quote, where writing goes on.
    el.select(Math.min(before.length + block.length + trail.length, draft.length));
    el.focus();
  }
  // Inserts an inline embed when the menu is in embed mode (`//`) OR when forced (Shift+Enter /
  // Shift-click); otherwise a chip link. The `//` path is the one that works with a tap alone.
  async function chooseSlash(meta: ObjectMeta, forceEmbed = false) {
    const el = editorEl;
    if (!el) return;
    const caret = el.selection().from;
    const ref = forceEmbed || slash.embed ? embedFor(meta) : refFor(meta);
    // A `[[name]]` typed whole: its closing brackets go with it.
    const rest = draft.slice(caret);
    const after =
      draft.startsWith('[[', slash.from) && rest.startsWith(']]') ? rest.slice(2) : rest;
    draft = draft.slice(0, slash.from) + ref + after;
    closeSlash();
    onInput();
    await tick();
    const pos = slash.from + ref.length;
    el.select(pos);
    el.focus();
  }
</script>

<svelte:window onkeydown={onPaneKey} onpopstate={onPopState} onpagehide={flushPendingSave} />
<!-- Per-pane on purpose. The `onkeydown` above is shared and therefore has to ask `ownsKeys()`
     which pane should act; this is the opposite case — every open editor with unsaved text wants to
     flush its own, and the one that does not have any returns immediately. -->
<svelte:document onvisibilitychange={onPageHidden} />

<article
  class="panel"
  class:wide
  class:solo
  class:board-full={boardFull}
  bind:this={paneEl}
  onscrollcapture={() => editing && notePlace()}
  style:--read-max={readMax}
  style:--pane-w={paneW ? `${paneW}px` : null}
>
  {#if boardFull}
    <!-- The only chrome in full-screen: a small floating exit. Back button does the same. -->
    <button
      class="board-exit"
      onclick={() => history.back()}
      aria-label="exit full screen"
      title="Exit full screen (or press Back)">✕</button
    >
  {/if}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <header
    class:editing={!!(note && editing)}
    onclick={onHeaderClick}
    title={note && editing ? 'Tap the title (or press Ctrl+S / Esc) to finish editing' : undefined}
  >
    <!-- **A title, one ＋ and a ×, on every device.** The title and ＋ are 2026-09-11 (`decisions.md#ui`):
         "just a single title and a single plus to do things" — everything a note offers lives in the
         ＋'s window. The × is 2026-10-16 (*only notes are windows*): on a phone closing a note took the
         window list, its row and its ×; it is one press now, where a window is closed. -->
    <div class="title-row">
      {#if note && note.type === 'asset'}<span class="type" data-type={note.type}>{note.type}</span
        >{/if}
      <h2>{note ? (noteName(note) ?? 'Untitled') : 'note'}</h2>
      {#if note}
        <div
          class="options"
          use:clickOutside={() => {
            optionsOpen = false;
            captureOpen = false;
          }}
        >
          <button
            class="edit options-btn"
            bind:this={optionsBtn}
            onclick={() => {
              optionsOpen = !optionsOpen;
              captureOpen = false;
            }}
            aria-haspopup="dialog"
            aria-expanded={optionsOpen}
            aria-label="note options"
            title="More: details, media, export, history…">⋯</button
          >
          {#if optionsOpen}
            <!-- Dismissed by tapping outside (the wrapper's clickOutside), Escape, or its ✕ —
                 identically on a phone and a laptop. Each action closes it. Drawn in the browser's
                 top layer against the ＋ (`popup.ts`), so neither this note's window nor the bottom
                 bar can cut it off, and never wider or taller than the screen (`.options-window`). -->
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="options-window"
              use:popup={{ anchor: optionsBtn, align: 'end' }}
              role="dialog"
              tabindex="-1"
              aria-label="note options"
              onkeydown={(e) => e.key === 'Escape' && (optionsOpen = false)}
            >
              <div class="options-head">
                <span>Options</span>
                <button
                  class="opt-close"
                  onclick={() => (optionsOpen = false)}
                  aria-label="close options">✕</button
                >
              </div>
              <!-- No Done: editing ends by tapping the title, Escape, Ctrl+S, or leaving the note. -->
              <!-- **No Edit either** (2026-10-11): a click on the note's text opens the editor, on
                   every device. A board has no text to click into, so its details form — which is
                   what editing a board means — keeps its entry. -->
              {#if isBoard && !editing}
                <button
                  class="opt"
                  onclick={() => {
                    optionsOpen = false;
                    void toggleEdit();
                  }}
                >
                  Details
                </button>
              {/if}
              {#if !isBoard && !isDiscussion}
                <button
                  class="opt"
                  aria-expanded={editing && detailsOpen}
                  onclick={() => {
                    optionsOpen = false;
                    if (editing && detailsOpen) {
                      detailsOpen = false;
                      return;
                    }
                    // Into editing without focusing the text: on a phone that would raise the
                    // keyboard over the very fields that were asked for.
                    editing = true;
                    detailsOpen = true;
                  }}
                >
                  {editing && detailsOpen ? 'Hide details' : 'Details'}
                </button>
              {/if}
              {#if !isBoard && !isDiscussion && !coarsePointer}
                <!-- **Not on a touch screen**, where the quick row above the keyboard has record and
                     add-a-file one tap away while writing (the owner, 2026-10-11: *"now that we have
                     the lower commands we can use them directly"*). One place per device, not two.

                     **Opened in place, inside this window** — never a menu hanging off a menu, which is
                     how ＋ Media ended up half off the left edge of a phone. -->
                <!-- No Dictate here (2026-10-24, *a note's ＋ has no Dictate*): Add media → Record
                     audio, then `/transcribe`, says the same and keeps the recording. -->
                <button
                  class="opt"
                  aria-expanded={captureOpen}
                  onclick={() => (captureOpen = !captureOpen)}
                  >Add media<span class="opt-caret" aria-hidden="true"
                    >{captureOpen ? '▾' : '▸'}</span
                  ></button
                >
                {#if captureOpen}
                  <div class="opt-sub" role="group" aria-label="add media">
                    <!-- In-app recorder: same web-audio path on every device (browser + phone WebView). -->
                    <button class="opt" onclick={() => addMedia(startRecordingFlow)}
                      >Record audio</button
                    >
                    {#each CAPTURE as kind (kind.label)}
                      <button class="opt" onclick={() => addMedia(() => capture(kind))}
                        >{kind.label}</button
                      >
                    {/each}
                  </div>
                {/if}
              {/if}
              {#if isBoard || canWiden}
                <button
                  class="opt"
                  onclick={() => {
                    optionsOpen = false;
                    if (isBoard) enterBoardFull();
                    else ontogglewide?.();
                  }}
                >
                  {isBoard || !wide ? 'Full screen' : 'Exit full screen'}
                </button>
              {/if}
              {#if !isBoard && !isPhone()}
                <!-- **Full width, this note only** (Notion's switch; `readingWidth.svelte.ts`). Not on a
                     phone, where the note is already the screen's width. -->
                <button
                  class="opt"
                  aria-pressed={fullWidth(id)}
                  onclick={() => {
                    optionsOpen = false;
                    setFullWidth(id, !fullWidth(id));
                  }}
                >
                  {fullWidth(id) ? 'Readable width' : 'Full width'}
                </button>
              {/if}
              {#if !isBoard && !isDiscussion}
                <!-- **⋯ → Export and History** (`decisions.md` 2026-11-22, later). -->
                <button
                  class="opt"
                  aria-expanded={exportOpen}
                  onclick={() => (exportOpen = !exportOpen)}
                  >Export<span class="opt-caret" aria-hidden="true">{exportOpen ? '▾' : '▸'}</span
                  ></button
                >
                {#if exportOpen}
                  <div class="opt-sub" role="group" aria-label="export">
                    <button
                      class="opt"
                      onclick={() => {
                        optionsOpen = false;
                        exportOpen = false;
                        exportMarkdown(note!.id).catch((e) => (error = String(e)));
                      }}>Markdown (.md)</button
                    >
                    <button
                      class="opt"
                      onclick={() => {
                        optionsOpen = false;
                        exportOpen = false;
                        void exported(exportPdf);
                      }}>PDF (print)</button
                    >
                    <button
                      class="opt"
                      onclick={() => {
                        optionsOpen = false;
                        exportOpen = false;
                        void exported(exportHtml);
                      }}>Web page (.html)</button
                    >
                  </div>
                {/if}
                <button
                  class="opt"
                  onclick={() => {
                    optionsOpen = false;
                    historyOpen = true;
                  }}>History…</button
                >
                <button
                  class="opt"
                  onclick={() => {
                    optionsOpen = false;
                    if (!note) return;
                    const ref = `note:${note.id}`;
                    (pinnedHome ? unpinFromHome(ref) : pinToHome(ref))
                      .then(() => (pinnedHome = !pinnedHome))
                      .catch((e) => (error = String(e)));
                  }}>{pinnedHome ? 'Remove from Home' : 'Pin to Home'}</button
                >
              {/if}
              {#if isPaper && clipboardAvailable}
                <button
                  class="opt"
                  onclick={() => {
                    optionsOpen = false;
                    void copyBibtex();
                  }}
                >
                  {copiedBibtex ? 'Copied' : 'Copy as BibTeX'}
                </button>
              {/if}
              <!-- Hidden on a paired device: `open_external` hands the file to whatever the
                   *computer* thinks owns it, so pressing it on a tablet launches something on a
                   screen you are not looking at. The server refuses it too — this only spares
                   the user a button that could not work. -->
              {#if note.type === 'asset' && note.assets.length && !isRemote()}
                <button
                  class="opt"
                  onclick={() => {
                    optionsOpen = false;
                    openExternal(note!.assets[0]).catch((e) => (error = String(e)));
                  }}>Open externally</button
                >
              {/if}
              <!-- **Recall** (`decisions.md` 2026-11-29): the note drawn with its highlights covered. -->
              {#if !editing && !isBoard && !isDiscussion}
                <button
                  class="opt"
                  onclick={() => {
                    optionsOpen = false;
                    enterRecall();
                  }}>Recall</button
                >
              {/if}
              <!-- **Moving content, both ways** (`decisions.md` 2026-11-16, *one library of notes*): in
                   Options, so the note's head stays the title, one ＋ and a ×. -->
              <button
                class="opt"
                onclick={() => {
                  optionsOpen = false;
                  window.dispatchEvent(
                    new CustomEvent('fm-bring-to-room', {
                      detail: fromNote(
                        note!,
                        String(getSelection() ?? ''),
                        `${appToday()} ${clockText()}`,
                      ),
                    }),
                  );
                }}>Bring into another note…</button
              >
              {#if note.start}
                <button
                  class="opt"
                  onclick={() => {
                    optionsOpen = false;
                    const u = calendarEvent({
                      title: note!.title || 'Event',
                      start: note!.start!,
                      end: note!.due,
                      details: outText(),
                      location:
                        typeof note!.props?.location === 'string' ? note!.props.location : '',
                    });
                    if (u) openOutside(u);
                  }}>Add to calendar</button
                >
                <button
                  class="opt"
                  onclick={() => {
                    optionsOpen = false;
                    const ics = icsEvent({
                      title: note!.title || 'Event',
                      start: note!.start!,
                      end: note!.due,
                      details: outText(),
                      uid: `${note!.id}@formicaria`,
                    });
                    if (ics) download(`${note!.title || 'event'}.ics`, ics, 'text/calendar');
                  }}>Save as calendar file (.ics)</button
                >
              {/if}
              <button
                class="opt"
                onclick={() => {
                  optionsOpen = false;
                  shareOut(note!.title || '', outText());
                }}>Share…</button
              >
              {#if bridged()}
                <button
                  class="opt"
                  onclick={() => {
                    optionsOpen = false;
                    bridgeUp({
                      up: 'open-tab',
                      address: `note:${note!.id}`,
                      title: note!.title || 'Untitled',
                    });
                  }}>Open as a tab</button
                >
              {/if}
              {#if canCopy}
                <button
                  class="opt"
                  onclick={() => {
                    optionsOpen = false;
                    copyOpen = true;
                  }}>Copy to…</button
                >
              {/if}
              <button
                class="opt danger"
                onclick={() => {
                  optionsOpen = false;
                  confirmingDelete = true;
                }}>Delete</button
              >
              <button
                class="opt"
                onclick={() => {
                  optionsOpen = false;
                  onclose();
                }}>Close</button
              >
              <!-- Whose note this is: information, not controls, so it sits at the foot. -->
              <div class="options-info">
                {#if note.vault}<VaultBadge vault={note.vault} />{/if}
                <EditedBy edit={lastEditFor(note.id)} />
              </div>
            </div>
          {/if}
        </div>
      {/if}
      <!-- Outside `{#if note}`: a note that failed to load is still a window, and still closes. -->
      <button
        class="edit close-note"
        onclick={(e) => {
          e.stopPropagation();
          onclose();
        }}
        aria-label="close note"
        title="Close">✕</button
      >
    </div>
    {#if recording}
      <div class="recording" role="status" aria-live="polite">
        <span class="rec-dot" aria-hidden="true"></span>
        <span class="rec-time"
          >{dictating ? 'Listening' : 'Recording'}
          {Math.floor(recordSecs / 60)}:{String(recordSecs % 60).padStart(2, '0')}</span
        >
        <button class="rec-stop" onclick={finishRecording}
          >{dictating ? 'Stop & write' : 'Stop & add'}</button
        >
        <button class="rec-cancel" onclick={cancelRecording}>Cancel</button>
      </div>
    {:else if writingDown}
      <div class="recording writing" role="status" aria-live="polite">
        <span class="rec-time">Writing down what you said…</span>
      </div>
    {/if}
    <!-- One hidden input, reconfigured per source, and present whether or not the editor is open,
         since Add media may be what opens it. `multiple` because the library picker is the natural
         place to add several at once, and `ingestAll` already loops. -->
    <input class="capture-input" type="file" multiple bind:this={captureEl} onchange={onCaptured} />
  </header>
  {#if confirmingDelete}
    <div class="confirm" role="alertdialog" aria-label="confirm delete">
      <span
        >Delete this note? You can undo this from the ↶ menu, or bring it back later from Recently
        deleted.</span
      >
      <div class="confirm-actions">
        <button class="edit" onclick={() => (confirmingDelete = false)}>Cancel</button>
        <button class="edit danger solid" onclick={confirmDelete}>Delete</button>
      </div>
    </div>
  {/if}
  {#if copyOpen && otherVaults.length}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="copy-pop"
      role="dialog"
      tabindex="-1"
      aria-label="copy to another vault"
      use:clickOutside={() => (copyOpen = false)}
      onkeydown={(e) => e.key === 'Escape' && (copyOpen = false)}
    >
      <p class="copy-warn">
        Copying writes a <strong>new note</strong> into another vault's repository —
        <strong>permanent in that vault's git history</strong>. By default only the text is copied;
        links and attached files are removed. Pick a vault:
      </p>
      <label class="copy-opt">
        <input type="checkbox" bind:checked={copyWithAssets} aria-label="also copy the files" />
        Also copy the files into that vault
      </label>
      {#if copyConfirm}
        {@const cc = copyConfirm}
        <!-- The sharper confirm: replacing an existing copy and/or carrying the files, both
               permanent in that vault's history. Warning-coloured, and still reversible —
               Cancel backs out before anything runs. -->
        <div class="copy-danger" role="alertdialog" aria-label="confirm copy">
          <span>
            <strong>{cc.vault}</strong>
            {#if cc.existing}
              already has a copy of this note — copying again replaces it{#if copyWithAssets}, and
                writes its files there{/if}. Written into that vault's repository — permanent in its
              git history.
            {:else}
              — copy the note and its files here. Written into that vault's repository — permanent
              in its git history.
            {/if}
          </span>
          <div class="confirm-actions">
            <button class="edit" onclick={() => (copyConfirm = null)}>Cancel</button>
            <button class="edit danger solid" onclick={() => doCopy(cc.vault)}>
              {cc.existing ? 'Replace copy' : 'Copy with files'}
            </button>
          </div>
        </div>
      {:else}
        <div class="copy-targets">
          {#each otherVaults as v (v)}
            <button class="edit" onclick={() => requestCopy(v)} title={`Copy into ${v}`}>{v}</button
            >
          {/each}
          <button class="edit" onclick={() => (copyOpen = false)}>Cancel</button>
        </div>
      {/if}
    </div>
  {/if}
  {#if copyUndo}
    <div class="copy-undo" role="status">
      <span>
        {copyUndo.replaced > 0
          ? `Replaced the copy in ${copyUndo.vault}.`
          : `Copied to ${copyUndo.vault}.`}
      </span>
      <button class="edit" onclick={undoCopy}>Undo</button>
    </div>
  {/if}
  {#if error}
    <p class="err">{error}</p>
  {/if}
  {#if notice}
    <p class="note-notice">{notice}</p>
  {/if}
  {#if note}
    {#if editing && (isBoard || detailsOpen)}
      <div class="props">
        <label class="field">
          <span>Status</span>
          <input
            aria-label="status"
            list="np-statuses"
            bind:value={pStatus}
            oninput={() => setPropDebounced('status', pStatus)}
            placeholder="e.g. todo, doing, done"
            spellcheck="false"
          />
          <datalist id="np-statuses">
            {#each statuses as st (st)}<option value={st}></option>{/each}
          </datalist>
        </label>
        <label class="field">
          <span>Start</span>
          <span class="when">
            <input
              aria-label="start"
              type="date"
              bind:value={pStart}
              onchange={() => setStamp('start')}
            />
            <input
              aria-label="start time"
              type="time"
              bind:value={pStartTime}
              onchange={() => setStamp('start')}
              disabled={!pStart}
              title={pStart
                ? 'Optional — leave empty for an all-day item'
                : 'Set a start date first'}
            />
          </span>
        </label>
        <label class="field">
          <span>Due</span>
          <span class="when">
            <input
              aria-label="due"
              type="date"
              bind:value={pDue}
              onchange={() => setStamp('due')}
            />
            <input
              aria-label="due time"
              type="time"
              bind:value={pDueTime}
              onchange={() => setStamp('due')}
              disabled={!pDue}
              title={pDue ? 'Optional — leave empty for an all-day item' : 'Set a due date first'}
            />
          </span>
        </label>
        <label class="field checkbox">
          <input
            aria-label="hard deadline"
            type="checkbox"
            bind:checked={pHard}
            onchange={() => setProp('hard', pHard ? 'true' : 'false')}
          />
          <span>Hard deadline</span>
        </label>
        <label class="field wide">
          <span>Title</span>
          <input
            aria-label="title"
            bind:value={pTitle}
            oninput={() => setPropDebounced('title', pTitle)}
            placeholder="optional title"
            spellcheck="false"
          />
        </label>
        <label class="field wide">
          <span>Tags</span>
          <input
            aria-label="tags"
            bind:value={pTags}
            oninput={() => setPropDebounced('tags', pTags)}
            placeholder="comma separated"
            spellcheck="false"
          />
        </label>
        {#each customKeys as key (key)}
          <label class="field wide">
            <span>{key}</span>
            {#if STRUCTURAL.includes(key)}
              <input
                aria-label={key}
                value={customValue(key)}
                readonly
                title="Set by formicaria itself — editing it here would detach this note from the view it belongs to."
              />
            {:else}
              <input
                aria-label={key}
                value={customValue(key)}
                oninput={(e) => editCustom(key, e.currentTarget.value)}
                placeholder="empty removes this property"
                spellcheck="false"
              />
            {/if}
          </label>
        {/each}
        <div class="field wide add-prop">
          <span>Add</span>
          <span class="pair">
            <input
              aria-label="new property name"
              bind:value={newPropKey}
              placeholder="name, e.g. author"
              spellcheck="false"
              onkeydown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void addCustomProp();
                }
              }}
            />
            <input
              aria-label="new property value"
              bind:value={newPropValue}
              placeholder="value"
              spellcheck="false"
              onkeydown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void addCustomProp();
                }
              }}
            />
            <button class="add-prop-btn" onclick={addCustomProp} disabled={!newPropKey.trim()}
              >Add</button
            >
          </span>
        </div>
      </div>
    {/if}
    {#if isDiscussion}
      <!-- A discussion has no document body; its content is the thread below, always shown. -->
    {:else if isBoard}
      <Whiteboard body={note.body} theme={boardTheme} onSave={saveBoard} />
    {:else if editing}
      <div class="editor-wrap">
        {#snippet fmtButtons()}
          <button
            class="fmt-btn"
            title={'Bold' + keyFor('bold')}
            aria-label="bold"
            onclick={() => wrapSel('**', '**', 'bold')}><b>B</b></button
          >
          <button
            class="fmt-btn"
            title={'Italic' + keyFor('italic')}
            aria-label="italic"
            onclick={() => wrapSel('*', '*', 'italic')}><i>I</i></button
          >
          <button
            class="fmt-btn"
            title={'Highlight' + keyFor('highlight')}
            aria-label="highlight"
            onclick={() => wrapSel('==', '==', 'text')}>==</button
          >
          <button
            class="fmt-btn code"
            title={'Code' + keyFor('code')}
            aria-label="code"
            onclick={() => wrapSel('`', '`', 'code')}>{'</>'}</button
          >
          <div class="fmt-color">
            <button
              class="fmt-btn"
              title="Colour"
              aria-label="colour"
              aria-expanded={colorOpen}
              onclick={() => (colorOpen = !colorOpen)}>A<span class="caret">▾</span></button
            >
            {#if colorOpen}
              <ul class="fmt-colors" role="listbox" aria-label="colour token" use:popup>
                {#each TEXT_TOKENS as t (t)}
                  <li>
                    <button
                      class="fmt-color-opt"
                      data-token={t}
                      onclick={() => wrapSel('[', `]{.${t}}`, 'text')}>{t}</button
                    >
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
          <button class="fmt-btn" title="Link" aria-label="link" onclick={insertLink}>🔗</button>
          <div class="fmt-color">
            <button
              class="fmt-btn"
              title="Block format"
              aria-label="block format"
              aria-expanded={blockOpen}
              onclick={() => (blockOpen = !blockOpen)}>¶<span class="caret">▾</span></button
            >
            {#if blockOpen}
              <ul class="fmt-colors" role="listbox" aria-label="block format" use:popup>
                <li><button class="fmt-block-opt" onclick={() => heading(1)}>Heading 1</button></li>
                <li><button class="fmt-block-opt" onclick={() => heading(2)}>Heading 2</button></li>
                <li><button class="fmt-block-opt" onclick={() => heading(3)}>Heading 3</button></li>
                <li><button class="fmt-block-opt" onclick={bullets}>• Bullet list</button></li>
                <li><button class="fmt-block-opt" onclick={numbered}>1. Numbered list</button></li>
                <li><button class="fmt-block-opt" onclick={quoteSel}>❝ Quote</button></li>
              </ul>
            {/if}
          </div>
        {/snippet}
        <!-- The editor, behind `editor/handle.ts`: it draws the note finished while it is written
             and holds its exact text. -->
        <LiveEditor
          bind:this={editorEl}
          bind:value={draft}
          oninput={onInput}
          onkeydown={onEditorKeydown}
          onselect={onEditorSelect}
          ondragover={onDragOver}
          ondrop={onDrop}
          onpaste={onPaste}
          embeds={drawEmbed}
          onblur={() => (fmtBar = null)}
          onlink={followLink}
          undoLabel={`typing in “${noteName(note) ?? 'a note'}”`}
        />
        {#if adding}<span class="adding">Adding…</span>{/if}
        {#if slash.open && slash.mode === 'highlights'}
          <!-- `((`: highlights, to quote (`decisions.md` 2026-11-29). The same menu as `/` and `[[`. -->
          <ul
            class="slash-menu"
            class:fixed-pos={coarsePointer}
            role="listbox"
            aria-label="quote a highlight"
            use:popup={{ anchor: slashBox }}
            use:clickOutside={closeSlash}
            onpointerdown={(e) => {
              if (e.pointerType === 'mouse') e.preventDefault();
            }}
          >
            {#each slash.marks as h, i (`${h.note}:${h.text}:${i}`)}
              <!-- svelte-ignore a11y_click_events_have_key_events -->
              <li
                role="option"
                aria-selected={i === slash.active}
                class:active={i === slash.active}
                onclick={() => void chooseMark(h)}
              >
                <span class="slash-mark"
                  >{h.text.length > 90 ? `${h.text.slice(0, 89)}…` : h.text}</span
                >
                <span class="slash-from">{h.title}</span>
              </li>
            {/each}
            <li class="slash-hint says" aria-live="polite">
              {#if allMarks && !allMarks.length}
                No highlights yet: select words while reading, then Highlight.
              {:else if !slash.marks.length}
                No highlight has these words.
              {:else}
                <kbd>↵</kbd> quote it, with a link back
              {/if}
            </li>
          </ul>
        {:else if slash.open && slash.results.length}
          <ul
            class="slash-menu"
            class:embedding={slash.embed}
            class:fixed-pos={coarsePointer}
            role="listbox"
            aria-label={slash.embed ? 'insert an embed' : 'insert a link or embed'}
            use:popup={{ anchor: slashBox }}
            use:clickOutside={closeSlash}
            onpointerdown={(e) => {
              // Mouse: keep the textarea focused so the menu doesn't blur-close. Touch: do NOT
              // preventDefault — that would block scrolling the list (and select on thumb-down).
              if (e.pointerType === 'mouse') e.preventDefault();
            }}
          >
            {#each slash.results as r, i (r.id)}
              <!-- Keyboard selection is the editor's Arrow/Enter path (onEditorKeydown); the click
                     is the pointer shortcut, so no per-item key handler is needed. -->
              <!-- svelte-ignore a11y_click_events_have_key_events -->
              <li
                role="option"
                aria-selected={i === slash.active}
                class:active={i === slash.active}
                onclick={(e) => chooseSlash(r, e.shiftKey)}
              >
                <span class="slash-type" data-type={r.type}>{r.type}</span>
                <span class="slash-title">{r.title ?? r.preview}</span>
              </li>
            {/each}
            <li class="slash-hint" aria-hidden="true">
              {#if slash.embed}
                <kbd>//</kbd> embedding — tap to insert
              {:else}
                <kbd>↵</kbd> link · <kbd>⇧↵</kbd> or <kbd>//</kbd> embed
              {/if}
            </li>
          </ul>
        {/if}
        {#if fmtBar && !slash.open && coarsePointer}
          <!-- **Touch only**: the bar while text is selected, below the selection, placed by `popup`
               (see `onEditorSelect`). With a precise pointer the same buttons are always along the
               top of the note, so a second copy over the text would only be in the way.
               `pointerdown` is prevented so a press keeps the selection. -->
          <div
            class="fmt-bar fmt-bar-float"
            class:touch={coarsePointer}
            role="toolbar"
            tabindex="-1"
            aria-label="format selection"
            use:popup={{
              anchor: fmtBar,
              prefer: coarsePointer ? 'below' : 'above',
              gap: coarsePointer ? HANDLES : 6,
            }}
            onpointerdown={(e) => e.preventDefault()}
          >
            {@render fmtButtons()}
          </div>
        {/if}
        <!-- **With a mouse and keyboard the format options are always there, as one short line
             under the note** (the owner, 2026-10-11; `decisions.md#ui`). It stands where the line
             of tips used to be. Each option says what it is in a word and works at the cursor:
             with nothing selected a mark is opened and closed around the caret, and a line style
             applies to the line being written. A press keeps the editor's focus and selection.
             On touch the quick row and the bar under a selection do this job. -->
        {#if !coarsePointer}
          <div
            class="fmt-bar fmt-bar-foot"
            role="toolbar"
            tabindex="-1"
            aria-label="format"
            onpointerdown={(e) => e.preventDefault()}
          >
            {@render fmtButtons()}
          </div>
        {/if}
      </div>
    {:else}
      {#if recipeOf && onopenrecipe}
        <div class="recipe-bar">
          <button type="button" class="recipe-go" onclick={() => onopenrecipe(recipeOf)}>
            Ingredients and servings
          </button>
          <span class="muted">— counted in Food; everything else is this note.</span>
        </div>
      {/if}
      <!-- Chips are built by render.ts, so one delegated listener beats
             re-binding per chip on every render. The handler only acts on a
             .note-chip, and each chip is a real <button> — so the keyboard path
             works natively and this stays a click-target shortcut, not the only
             way in.
             A click anywhere else here opens the editor (`onReadClick`); there is
             no Edit button. A pointer gesture has no keyboard equivalent, so the
             view is focusable and Enter does the same job — otherwise the keyboard
             would have no way in at all. -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <div
        class="read"
        bind:this={content}
        data-highlights={isBoard || isDiscussion || recall ? undefined : ''}
        data-note-id={note?.id}
        class:recall
        tabindex="0"
        onclick={onReadClick}
        onkeydown={(e) => {
          if (recall) {
            const c = (e.target as HTMLElement).closest?.<HTMLElement>(COVER);
            if (c && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              show(c);
            }
            return;
          }
          // Only when the view itself has focus — never when a chip inside it does.
          if (e.key === 'Enter' && e.target === content) {
            e.preventDefault();
            void openEditor();
          }
        }}
        title={recall ? undefined : 'Click to edit'}
      ></div>
      {#if recall}
        <!-- Recall's own line, at the foot of the view (inside the phone's usable area). -->
        <div class="recall-bar" role="toolbar" aria-label="recall">
          {#if grading}
            <span class="recall-say">How did it go?</span>
            <button type="button" onclick={() => void gradeRecall('again')}>Again</button>
            <button type="button" onclick={() => void gradeRecall('good')}>Good</button>
            <button type="button" onclick={() => void gradeRecall('easy')}>Easy</button>
            <button type="button" class="quiet" onclick={() => void gradeRecall(null)}
              >Not now</button
            >
          {:else if covers.all === 0}
            <span class="recall-say"
              >Nothing to recall yet: highlight words, or write a line as question :: answer.</span
            >
            <ManualLink page="user/highlights-and-review.html" section="recall-and-review" />
            <button type="button" onclick={leaveRecall}>Done</button>
          {:else}
            <span class="recall-say">{covers.hidden} of {covers.all} hidden</span>
            <button type="button" onclick={showNext} disabled={!covers.hidden}>One by one</button>
            <button type="button" onclick={showAll} disabled={!covers.hidden}>Show all</button>
            <button type="button" class="main" onclick={() => (grading = true)}>Done</button>
          {/if}
        </div>
      {/if}
    {/if}

    <!-- Discussion. Inside the note's own pane rather than a pane of its own: a discussion
           is *about* a note, and two panes could drift apart on screen (panes are capped at 8
           anyway). Collapsed by default and fetched on open, so a note that nobody has
           discussed costs nothing to display. -->
    {#if backRefs.length}
      <!-- "Linked from": the reverse of the note references in this note's body, shown only when
             non-empty. Clicking one opens it in a pane, the same navigation as a chip. -->
      <section class="backlinks">
        <div class="backlinks-head">Linked from</div>
        <div class="backlinks-list">
          {#each backRefs as b (b.id)}
            <button class="backlink" onclick={() => onnavigate?.(b.id)} title={b.title ?? b.id}>
              {#if b.vault}<VaultBadge vault={b.vault} />{/if}
              <span class="backlink-title">{b.title || b.preview || b.id}</span>
            </button>
          {/each}
        </div>
      </section>
    {/if}
    {#if note && !isBoard}
      <section class="discussion" class:is-discussion={isDiscussion}>
        {#if isDiscussion}
          <!-- The discussion IS the note; its title is the at-a-glance label, editable here
                 because a discussion has no separate edit mode. -->
          <input
            class="disc-title"
            value={note.title ?? ''}
            onchange={(e) => renameDiscussion(e.currentTarget.value)}
            placeholder="Discussion title"
            aria-label="discussion title"
          />
        {:else}
          <button class="disc-toggle" onclick={toggleDiscussion} aria-expanded={discOpen}>
            <span class="disc-caret" class:open={discOpen}>▸</span>
            Discussion{#if discCount > 0}<span class="disc-count">{discCount}</span>{/if}
          </button>
        {/if}
        {#if discOpen}
          {#each discMessages as m (m.id)}
            <!-- Indent from the server's `depth`: it is capped and cycle-guarded there, so a
                   hand-edited `reply_to` cannot push a row off-screen or hang this loop. -->
            <div class="disc-msg" style="margin-left: {m.depth * 1.1}rem">
              <div class="disc-meta">
                {#if m.vault}<VaultBadge vault={m.vault} />{/if}
                <EditedBy edit={lastEditFor(m.id)} />
                <button class="disc-reply" onclick={() => startReply(m.id)}>Reply</button>
                <button
                  class="disc-del"
                  class:confirming={confirmingMsg === m.id}
                  onclick={() => deleteMessage(m.id)}
                  onblur={() => {
                    if (confirmingMsg === m.id) confirmingMsg = null;
                  }}>{confirmingMsg === m.id ? 'Delete?' : 'Delete'}</button
                >
              </div>
              <p class="disc-body">{m.body}</p>
            </div>
          {/each}
          {#if noteProposal}
            <!-- The note's current PR, in the same view as its discussion: the proposed change, and
                   Accept/Reject. Refine it by continuing the conversation above (@name /research or
                   /propose again revises this same proposal). Not a separate discussion. -->
            <div class="disc-pr">
              <p class="disc-pr-head">Proposed change · reply above to refine, then:</p>
              <ProposalReview
                id={noteProposal}
                onaccepted={onProposalAccepted}
                onrejected={onProposalRejected}
              />
            </div>
          {/if}
          {#if agentWorking}
            <!-- The turning wheel: shows the whole pipeline is at work (not only the LLM), names
                   the current stage, and shows elapsed seconds so "slow" reads differently from
                   "hung". It disappears the instant the reply lands or a timeout clears the status. -->
            <div class="disc-working" role="status" aria-live="polite">
              <span class="disc-spinner" aria-hidden="true"></span>
              <span class="disc-working-text">{agentWorking.stage}…</span>
              {#if agentWorking.elapsed >= 3}
                <span class="disc-working-elapsed">{agentWorking.elapsed}s</span>
              {/if}
            </div>
            {#if agentWorking.draft}
              <p class="disc-body disc-draft">{agentWorking.draft}</p>
            {/if}
          {/if}
          <div class="disc-compose">
            {#if replyTo && replyTo !== note?.id}
              <p class="disc-replying">
                Replying to a message ·
                <button class="disc-cancel" onclick={() => (replyTo = note?.id ?? '')}
                  >to the note instead</button
                >
              </p>
            {/if}
            <div class="disc-compose-box">
              <textarea
                class="disc-input"
                bind:this={discInputEl}
                bind:value={replyDraft}
                onkeydown={onReplyKeydown}
                oninput={onReplyInput}
                onblur={() => setTimeout(() => (atMenu = { ...atMenu, open: false }), 120)}
                placeholder="Add to the discussion… type @ to call an assistant"
                aria-label="write a message"></textarea>
              {#if atMenu.open}
                <ul class="at-menu" role="listbox" use:popup={{ prefer: 'above' }}>
                  {#each atMenu.results as name, i (name)}
                    <li>
                      <button
                        class="at-option"
                        class:active={i === atMenu.index}
                        role="option"
                        aria-selected={i === atMenu.index}
                        onmousedown={(e) => {
                          e.preventDefault();
                          chooseAtMention(name);
                        }}
                        ><span
                          class="at-dot"
                          class:online={agentsOnline.some(
                            (n) => n.toLowerCase() === name.toLowerCase(),
                          )}
                          title={agentsOnline.some((n) => n.toLowerCase() === name.toLowerCase())
                            ? 'active — ready to reply'
                            : 'not running'}
                        ></span>@{name}</button
                      >
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
            <div class="disc-commands" role="group" aria-label="assistant commands">
              {#each AGENT_COMMANDS as c (c.cmd)}
                <button
                  type="button"
                  class="disc-cmd"
                  title={c.hint}
                  onclick={() => insertCommand(c.cmd)}
                >
                  {c.cmd}
                </button>
              {/each}
            </div>
            {#if agentNotice}
              <p class="disc-agent-notice">
                {agentNotice}
                {#if askInstead}
                  <button
                    type="button"
                    class="disc-ask-instead"
                    disabled={discBusy}
                    onclick={() => {
                      const a = askInstead;
                      if (!a) return;
                      replyDraft = a.body;
                      askInstead = null;
                      agentNotice = null;
                      void sendReply();
                    }}>Ask @{askInstead.name} instead</button
                  >
                {/if}
              </p>
            {/if}
            <div class="disc-actions">
              {#if discError}<span class="disc-error">{discError}</span>{/if}
              <button
                class="disc-send"
                disabled={!replyDraft.trim() || discBusy}
                onclick={sendReply}
              >
                {discBusy ? 'Posting…' : 'Reply'}
              </button>
            </div>
          </div>
        {/if}
      </section>
    {/if}
  {:else if !error}
    <p class="loading slow-only">Loading…</p>
  {/if}
  {#if cellEdit}
    <!-- Tap-to-edit a table cell: a single-line input overlaid on the cell, prefilled with its
           *source* text. Enter or blur commits (patching just that cell); Escape cancels. -->
    <input
      class="cell-input"
      style="top: {cellEdit.top}px; left: {cellEdit.left}px; width: {cellEdit.width}px; height: {cellEdit.height}px"
      bind:value={cellEdit.value}
      aria-label="edit cell"
      onkeydown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitCell();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cellEdit = null;
        }
      }}
      onblur={commitCell}
      use:autofocus
    />
  {/if}
  {#if calloutPick}
    <!-- Tap a callout's type badge to change its kind. A small menu of the closed callout
           vocabulary, anchored under the badge; dismissed by tapping outside or Escape. -->
    <ul
      class="callout-picker"
      role="listbox"
      aria-label="callout type"
      use:popup={{ anchor: calloutPick.el }}
      use:clickOutside={() => (calloutPick = null)}
    >
      {#each CALLOUT_OPTIONS as t (t)}
        <li>
          <button type="button" class="callout-opt callout-{t}" onclick={() => pickCallout(t)}
            >{t}</button
          >
        </li>
      {/each}
    </ul>
  {/if}
  {#if markPick}
    {@const at = markPick}
    <!-- Tap a highlight: remove it, or edit there (`decisions.md` 2026-11-29). -->
    <ul
      class="callout-picker mark-picker"
      role="menu"
      aria-label="highlight"
      use:popup={{ anchor: at.el }}
      use:clickOutside={() => (markPick = null)}
    >
      <li>
        <button type="button" role="menuitem" onclick={() => void removeMark(at.el)}
          >Remove highlight</button
        >
      </li>
      <li>
        <button
          type="button"
          role="menuitem"
          onclick={() => {
            markPick = null;
            void openEditor(offsetAtPoint(at.x, at.y));
          }}>Edit here</button
        >
      </li>
    </ul>
  {/if}
  {#if editing && coarsePointer && !isBoard && !isDiscussion}
    <!-- Last in the pane, so with `margin-top: auto` and `position: sticky` it is the pane's bottom
         edge whatever is above it: the top of the keyboard when one is up. `pointerdown` is prevented
         so a press keeps the caret in the text and the keyboard up. -->
    <div
      class="quick-bar"
      role="toolbar"
      tabindex="-1"
      aria-label="quick actions"
      onpointerdown={(e) => e.preventDefault()}
      use:clickOutside={closeQuick}
    >
      <button
        class="quick-btn"
        aria-label="dictate"
        title="Dictate — say it, and it is written here"
        disabled={!!recording || writingDown}
        onclick={() => {
          closeQuick();
          startDictation();
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"
          ><rect x="9" y="3" width="6" height="11" rx="3" /><path
            d="M5 11a7 7 0 0 0 14 0M12 18v3"
          /></svg
        >
      </button>
      <button
        class="quick-btn"
        aria-label="record audio"
        title="Record audio"
        onclick={() => {
          closeQuick();
          startRecordingFlow();
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"
          ><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2" /></svg
        >
      </button>
      <div class="fmt-color">
        <button
          class="quick-btn"
          aria-label="add a photo or file"
          title="Add a photo or file"
          aria-expanded={quickMedia}
          onclick={() => {
            quickText = false;
            quickMedia = !quickMedia;
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"
            ><rect x="3" y="5" width="18" height="14" rx="2" /><circle
              cx="8.5"
              cy="10"
              r="1.5"
            /><path d="M21 16l-5-5-8 8" /></svg
          >
        </button>
        {#if quickMedia}
          <ul
            class="fmt-colors"
            role="listbox"
            aria-label="add a photo or file"
            use:popup={{ prefer: 'above' }}
          >
            {#each CAPTURE as kind (kind.label)}
              <li>
                <button
                  class="fmt-block-opt"
                  onclick={() => {
                    closeQuick();
                    capture(kind);
                  }}>{kind.label}</button
                >
              </li>
            {/each}
          </ul>
        {/if}
      </div>
      <button
        class="quick-btn"
        aria-label="checklist item"
        title="Checklist item"
        onclick={() => quickLines(checklist)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"
          ><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 12l3 3 5-6" /></svg
        >
      </button>
      <button
        class="quick-btn"
        aria-label="bullet"
        title="Bullet"
        onclick={() => quickLines(bullets)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"
          ><circle cx="5" cy="7" r="1.2" /><circle cx="5" cy="12" r="1.2" /><circle
            cx="5"
            cy="17"
            r="1.2"
          /><path d="M10 7h10M10 12h10M10 17h10" /></svg
        >
      </button>
      <div class="fmt-color">
        <button
          class="quick-btn"
          aria-label="text style"
          title="Text style"
          aria-expanded={quickText}
          onclick={() => {
            quickMedia = false;
            quickText = !quickText;
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6h14M12 6v13" /></svg>
        </button>
        {#if quickText}
          <ul
            class="fmt-colors"
            role="listbox"
            aria-label="text style"
            use:popup={{ prefer: 'above', align: 'end' }}
          >
            <li>
              <button class="fmt-block-opt" onclick={() => quickLines(() => heading(1))}
                >Heading 1</button
              >
            </li>
            <li>
              <button class="fmt-block-opt" onclick={() => quickLines(() => heading(2))}
                >Heading 2</button
              >
            </li>
            <li>
              <button class="fmt-block-opt" onclick={() => quickLines(() => heading(3))}
                >Heading 3</button
              >
            </li>
            <li>
              <button class="fmt-block-opt" onclick={() => quickLines(numbered)}
                >1. Numbered list</button
              >
            </li>
            <li>
              <button class="fmt-block-opt" onclick={() => quickLines(quoteSel)}>❝ Quote</button>
            </li>
          </ul>
        {/if}
      </div>
    </div>
  {/if}
  {#if historyOpen && note}
    <HistoryPanel
      id={note.id}
      title={noteName(note) ?? 'a note'}
      current={note.body}
      base={note.version}
      onclose={() => (historyOpen = false)}
      onrestored={() =>
        void getNote(note!.id).then((n) => {
          if (n) {
            loaded++;
            note = n;
            draft = n.body;
          }
        })}
    />
  {/if}
</article>

<style>
  .disc-ask-instead {
    margin-left: var(--space-2);
    padding: var(--space-1) var(--space-3);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--text);
    font: inherit;
    cursor: pointer;
  }
  .recipe-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-4) 0;
    font-size: var(--text-sm);
  }
  .recipe-go {
    padding: var(--space-1) var(--space-3);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--text);
    font: inherit;
    cursor: pointer;
  }
  /* Right-docked reading/editing sheet (Notion side-peek). The trail that holds this is a
     grid COLUMN of the app (App.svelte), no longer a modal overlay — so a pane fills its
     height (100%, not 100vh) and the trail column, not the viewport, sets the width. */
  .panel {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    width: clamp(32rem, 42vw, 44rem);
    max-width: 100%;
    flex: none; /* a trail column keeps its width; the row scrolls instead */
    scroll-snap-align: end;
    background: var(--surface);
    box-shadow: var(--shadow-lg);
    overflow-y: auto;
    animation: sheet-in var(--dur-med) var(--ease);
  }
  /* A lone pane fills the trail column exactly (docked cap, or the whole content area
     when wide); a second pane joining makes them fall back to their own width and scroll. */
  .panel.solo {
    width: 100%;
  }
  /* Pure full-screen board: the pane covers the whole viewport, over all app chrome — nothing but
     the canvas. The note header is hidden; only the floating ✕ (and the Back button) remain. */
  .panel.board-full {
    position: fixed;
    inset: 0;
    z-index: 200;
    width: 100vw;
    height: 100%;
    height: var(--app-h); /* excludes the phone's URL/nav bars where supported */
    max-width: none;
    overflow: hidden;
    box-shadow: none;
    animation: none;
  }
  .panel.board-full > header {
    display: none;
  }
  .board-exit {
    position: fixed;
    /* **The tokens, not raw `env()`.** This read `env(safe-area-inset-*)` directly, which is the
       one thing on the page that gets no correction at all: the shell now writes the real insets
       into `--safe-*`, and a fallback floor lives on those too. Reading `env()` here meant this
       button alone kept believing the inset was 0. */
    top: max(var(--safe-top), var(--space-2));
    right: max(var(--safe-right), var(--space-2));
    z-index: 210;
    display: grid;
    place-items: center;
    width: 2.4rem;
    height: 2.4rem;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface-elevated);
    color: var(--text);
    font-size: 1rem;
    cursor: pointer;
    opacity: 0.85;
  }
  .board-exit:hover {
    opacity: 1;
  }
  @keyframes sheet-in {
    from {
      transform: translateX(2rem);
      opacity: 0;
    }
    to {
      transform: none;
      opacity: 1;
    }
  }
  /* Full screen: a *solo* pane fills the viewport. The reading column below stays
     capped at --measure and centered, so prose is still comfortable. Once a
     second pane joins the trail, panes fall back to their column width — the
     whole point of following a link is seeing where you came from. */
  .panel.wide.solo {
    width: 100%;
    height: 100%;
    max-width: none;
    animation-name: page-in;
  }
  @keyframes page-in {
    from {
      transform: translateY(1rem);
      opacity: 0;
    }
    to {
      transform: none;
      opacity: 1;
    }
  }
  header {
    position: sticky;
    top: 0;
    z-index: 2;
    /* Two stacked rows, not one. See the markup: the title owns the first line. */
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
    background: var(--surface);
    border-bottom: 1px solid var(--border);
  }
  /* While editing, the header doubles as "Done": clicking its chrome (title, identity line —
     anything but a control) flushes the draft and returns to the read view, the intuitive twin
     of Ctrl+S / Esc. The accent underline is the mode signal; the pointer cursor the invitation. */
  header.editing {
    cursor: pointer;
    border-bottom-color: var(--accent);
  }
  .title-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }
  .type {
    font-size: var(--text-xs);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    padding: 0.05rem 0.5rem;
  }
  h2 {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: var(--text-md);
    color: var(--text);
    /* One line, elided — a very long title must not push the header into a paragraph. */
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .edit {
    background: var(--surface-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    color: var(--text);
    font-size: var(--text-xs);
    padding: var(--space-1) var(--space-3);
    cursor: pointer;
  }
  .edit:hover {
    border-color: var(--accent);
  }
  /* The ×: last in the title row, so at the top right like any window's; quiet until pointed at. */
  .close-note {
    flex: none;
    margin-left: auto;
    border-color: transparent;
    background: transparent;
    color: var(--text-muted);
  }
  /* Destructive actions: quiet danger tint on the outline, filled on the final
     confirm button so the irreversible click is unmistakable. */
  .edit.danger {
    color: var(--danger-fg);
  }
  .edit.danger:hover {
    border-color: var(--danger-fg);
  }
  .edit.danger.solid {
    background: var(--danger-fg);
    border-color: var(--danger-fg);
    color: var(--danger-bg);
    font-weight: 600;
  }
  /* The two-step delete confirmation strip. */
  .confirm {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-4);
    background: var(--danger-bg);
    color: var(--danger-fg);
    font-size: var(--text-sm);
    border-bottom: 1px solid var(--border);
  }
  .confirm-actions {
    display: flex;
    gap: var(--space-2);
    flex: none;
  }
  /* The "Copy to another vault" popover: a warning, an opt-in, and the vault targets.
     Reuses .edit button styling; no new modal system (it's an inline strip like .confirm). */
  .copy-pop {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
    background: var(--surface-elevated);
    border-bottom: 1px solid var(--border);
  }
  .copy-warn {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-muted);
    line-height: 1.5;
  }
  .copy-opt {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-sm);
    color: var(--text);
  }
  .copy-targets {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }
  /* The extra confirm for carrying the files — warning-coloured, reversible via Cancel. */
  .copy-danger {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);
    background: var(--danger-bg);
    color: var(--danger-fg);
    border: 1px solid var(--danger-fg);
    border-radius: var(--radius-sm);
    font-size: var(--text-sm);
    line-height: 1.4;
  }
  /* The post-copy Undo strip — a copy is sensitive, so it stays visibly reversible. */
  .copy-undo {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-4);
    background: var(--ok-bg);
    color: var(--ok-fg);
    font-size: var(--text-sm);
    border-bottom: 1px solid var(--border);
  }

  /* Transient success line (copied a file in), styled like App's .banner.notice. */
  .note-notice {
    margin: 0;
    padding: var(--space-2) var(--space-4);
    background: var(--ok-bg);
    color: var(--ok-fg);
    font-size: var(--text-sm);
  }
  /* The `＋`-options button and its window share one relative wrapper (the `.capture` shape),
     so the window is positioned against the *button*, not the header edge. */
  .options {
    position: relative;
    display: inline-flex;
  }
  /* The note-options window: a card under the ＋, not a dropdown list. **Always on the screen**
     (2026-09-11): placed by `popup` (lib/popup.ts) in the top layer, its right edge under the ＋'s,
     never wider than the screen less its gutters, scrolling within the height it has — the 2026-09-01
     overlay rule. The coordinates below are only where it would sit before `popup` places it. */
  .options-window {
    position: absolute;
    right: 0;
    top: calc(100% + 4px);
    z-index: 20;
    min-width: 13rem;
    max-width: min(20rem, calc(100vw - 2 * var(--space-3)));
    max-height: 70dvh;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--space-2);
    background: var(--surface-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-lg);
  }
  .options-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-1) var(--space-2) var(--space-2);
    color: var(--text-subtle);
    font-size: var(--text-xs);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .opt-close {
    background: none;
    border: 0;
    color: var(--text-subtle);
    font: inherit;
    cursor: pointer;
    line-height: 1;
  }
  /* Full-width rows with the ~44px touch target both platforms ask for — this window is for phones. */
  .opt {
    display: block;
    width: 100%;
    text-align: left;
    min-height: 2.75rem;
    padding: var(--space-2);
    background: none;
    border: none;
    border-radius: var(--radius-2, 6px);
    color: var(--text);
    font: inherit;
    cursor: pointer;
  }
  .opt:hover {
    background: var(--surface-hover);
  }
  .opt.danger {
    color: var(--danger-fg);
  }
  .opt-caret {
    float: right;
    color: var(--text-muted);
  }
  /* Add media's own list, opened in place inside the window. */
  .opt-sub {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0 0 var(--space-1) var(--space-2);
    padding-left: var(--space-2);
    border-left: 2px solid var(--border);
  }
  /* Whose note this is — the vault and who last edited — at the foot of the window, since the header is
     only the title now. Information rather than controls, so it reads quieter than the actions. */
  .options-info {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    margin-top: var(--space-1);
    padding: var(--space-2) var(--space-2) var(--space-1);
    border-top: 1px solid var(--border);
    color: var(--text-muted);
    font-size: var(--text-xs);
  }
  header > .recording {
    align-self: flex-start;
  }
  /* Hidden, never `display: none`: a display-none input cannot be opened by `.click()` in
     every engine, and this one is only ever driven programmatically. */
  .capture-input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
  }
  .recording {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.15rem 0.5rem;
    border: 1px solid var(--danger, #c0392b);
    border-radius: var(--radius-2, 6px);
    font-size: 0.85rem;
  }
  .rec-dot {
    width: 0.6rem;
    height: 0.6rem;
    border-radius: 50%;
    background: var(--danger, #c0392b);
    animation: rec-pulse 1s ease-in-out infinite;
  }
  @keyframes rec-pulse {
    50% {
      opacity: 0.25;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .rec-dot {
      animation: none;
    }
  }
  .rec-time {
    font-variant-numeric: tabular-nums;
    color: var(--danger, #c0392b);
  }
  .recording.writing {
    border-color: var(--border, currentColor);
  }
  .recording.writing .rec-time {
    color: inherit;
  }
  .recording button {
    min-height: 1.9rem;
    padding: 0 0.6rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-2, 6px);
    background: var(--surface);
    color: var(--text);
    font: inherit;
    font-size: 0.82rem;
    cursor: pointer;
  }
  @media (pointer: coarse) {
    .recording button {
      min-height: 2.75rem;
    }
  }
  /* The Obsidian/Notion-style properties form, shown in edit mode above the body. */
  .props {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: var(--space-2) var(--space-4);
    padding: var(--space-4) var(--space-5) var(--space-2);
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    font-size: var(--text-xs);
    color: var(--text-muted);
    min-width: 0;
  }
  .field.wide {
    grid-column: 1 / -1;
  }
  /* Date + optional time: the date takes the room it needs, the time is a narrow
     refinement beside it, and it dims until there's a date to attach it to. */
  .when {
    display: flex;
    gap: var(--space-1);
    min-width: 0;
  }
  .when input[type='date'] {
    flex: 1;
    min-width: 0;
  }
  .when input[type='time'] {
    flex: 0 0 auto;
    width: 6.5em;
  }
  .when input:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  /* A custom property whose value formicaria sets itself (`thread_of`, `mime`, …). Shown so the
     note has no hidden state, dimmed so it does not read as an invitation — writing a column name
     into one of these is exactly how a note gets stranded out of every view. */
  .field input[readonly] {
    opacity: 0.55;
    cursor: not-allowed;
  }
  /* Name + value + button on one row, the value taking the slack. */
  .add-prop .pair {
    display: flex;
    gap: var(--space-1);
    min-width: 0;
  }
  .add-prop .pair input:first-child {
    flex: 0 0 auto;
    width: 10em;
    min-width: 0;
  }
  .add-prop .pair input:nth-child(2) {
    flex: 1;
    min-width: 0;
  }
  .add-prop-btn {
    flex: 0 0 auto;
    padding: var(--space-1) var(--space-3);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    font-size: var(--text-xs);
    cursor: pointer;
  }
  .add-prop-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .field.checkbox {
    flex-direction: row;
    align-items: center;
    gap: var(--space-2);
    align-self: end;
    padding-bottom: var(--space-1);
  }
  .field input {
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    font-size: var(--text-sm);
  }
  .field.checkbox input {
    width: auto;
  }
  .editor-wrap {
    position: relative;
    flex: 1;
    display: flex;
    flex-direction: column;
  }
  .adding {
    position: absolute;
    top: var(--space-2);
    right: var(--space-4);
    font-size: var(--text-xs);
    color: var(--accent);
  }
  /* Anchored to the caret: `top`/`left` are set inline from the editor's `caretBox` on open, so
     the menu appears under what you are typing. The values here are only the
     fallback for a browser that never ran the measurement. */
  .slash-menu {
    position: absolute;
    top: 0;
    left: 0;
    z-index: 60;
    margin: 0;
    padding: var(--space-1);
    list-style: none;
    min-width: 16rem;
    max-height: 14rem;
    overflow-y: auto;
    background: var(--surface-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);
  }
  /* Embed mode (`//`) gets an accent frame so it's clear a tap will embed, not link. */
  .slash-menu.embedding {
    border-color: var(--accent);
  }
  /* Touch: fixed to the viewport (anchored at the top of the editor, above the keyboard), so it is
     always visible — the caret-anchored spot lands behind the on-screen keyboard on a phone. */
  .slash-menu.fixed-pos {
    position: fixed;
    max-width: min(20rem, 92vw);
    /* Anchored to the viewport, so nothing above it can scroll it into view — a long `/` list
       needs its own cap and its own scrollport, in `dvh`. */
    max-height: 60dvh;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  /* The formatting toolbar. With a mouse and keyboard it is always under the note, one short
     line (2026-10-11); on touch it appears under a selection. */
  .fmt-bar {
    display: flex;
    align-items: center;
    gap: 1px;
    padding: 2px;
    background: var(--surface-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
  }
  /* A precise pointer: one short line under the note, always. Each button is followed by its
     name in a word (taken from its label, so the two cannot disagree), which is the description
     the line of tips used to give. It stays at the foot while the note scrolls, and is part of
     the page, so it covers no line. */
  .fmt-bar-foot {
    position: sticky;
    bottom: 0;
    z-index: 5;
    flex: 0 0 auto;
    flex-wrap: wrap;
    gap: 0 var(--space-2);
    padding: var(--space-1) var(--space-4) var(--space-2);
    border: none;
    border-top: 1px solid var(--border);
    border-radius: 0;
    background: var(--surface);
    font-size: var(--text-xs);
    color: var(--text-subtle);
  }
  .fmt-bar-foot :global(.fmt-btn) {
    display: inline-flex;
    align-items: center;
    width: auto;
    padding-inline: 0.35rem;
    gap: 0.3rem;
  }
  .fmt-bar-foot :global(.fmt-btn[aria-label])::after {
    content: attr(aria-label);
    font-family: var(--font-sans);
    font-size: var(--text-xs);
    font-weight: 400;
    font-style: normal;
    color: var(--text-muted);
  }
  /* The bar under a selection, on touch. */
  .fmt-bar-float {
    position: absolute;
    z-index: 55;
    box-shadow: var(--shadow-md);
  }
  /* **Touch: fixed to the viewport, below the selection** — `onEditorSelect` measures where. Never
     wider than the screen, so on a narrow phone it scrolls sideways instead of running off the edge. */
  .fmt-bar-float.touch {
    position: fixed;
    max-width: calc(100vw - 2 * var(--space-2));
    overflow-x: auto;
    scrollbar-width: none;
  }
  .fmt-bar-float.touch::-webkit-scrollbar {
    display: none;
  }
  /* A finger's target, not a pointer's. More specific than `.fmt-btn` below, so order is moot. */
  .fmt-bar-float.touch .fmt-btn {
    min-width: 2.5rem;
    height: 2.5rem;
  }
  .fmt-btn {
    flex: none;
  }
  .fmt-btn {
    display: grid;
    place-items: center;
    min-width: 1.9rem;
    height: 1.9rem;
    padding: 0 0.35rem;
    background: none;
    border: none;
    border-radius: var(--radius-sm);
    color: var(--text);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
  }
  .fmt-btn:hover {
    background: var(--surface-hover);
  }
  .fmt-btn.code {
    font-family: var(--mono, monospace);
    font-size: var(--text-xs);
  }
  .fmt-btn .caret {
    font-size: 0.6em;
    margin-left: 1px;
  }
  .fmt-color {
    position: relative;
    display: inline-flex;
  }
  .fmt-colors {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 56;
    min-width: 6rem;
    margin: 0;
    padding: var(--space-1);
    list-style: none;
    background: var(--surface-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);
  }
  .fmt-color-opt {
    display: block;
    width: 100%;
    text-align: left;
    min-height: 2rem;
    padding: 0.1rem 0.4rem;
    background: none;
    border: none;
    border-radius: var(--radius-sm);
    font: inherit;
    font-weight: 600;
    text-transform: capitalize;
    cursor: pointer;
  }
  .fmt-color-opt:hover {
    background: var(--surface-hover);
  }
  .fmt-block-opt {
    display: block;
    width: 100%;
    text-align: left;
    min-height: 2rem;
    padding: 0.1rem 0.5rem;
    background: none;
    border: none;
    border-radius: var(--radius-sm);
    color: var(--text);
    font: inherit;
    white-space: nowrap;
    cursor: pointer;
  }
  .fmt-block-opt:hover {
    background: var(--surface-hover);
  }
  .fmt-color-opt[data-token='accent'] {
    color: var(--accent);
  }
  .fmt-color-opt[data-token='info'] {
    color: var(--tint-a);
  }
  .fmt-color-opt[data-token='ok'] {
    color: var(--tint-b);
  }
  .fmt-color-opt[data-token='warn'] {
    color: var(--tint-c);
  }
  .fmt-color-opt[data-token='muted'] {
    color: var(--muted);
  }
  /* The tap-to-edit table cell input, overlaid on the cell (fixed, to the viewport). */
  .cell-input {
    position: fixed;
    z-index: 55;
    box-sizing: border-box;
    min-height: 1.8rem;
    padding: 0 0.4rem;
    background: var(--surface-elevated);
    border: 1px solid var(--accent);
    border-radius: var(--radius-sm);
    color: var(--text);
    font: inherit;
  }
  /* The callout-type picker: a small menu placed against the tapped badge by `popup`. */
  .callout-picker {
    position: fixed;
    z-index: 60;
    margin: 0;
    padding: var(--space-1);
    list-style: none;
    min-width: 8rem;
    max-width: min(14rem, 90vw);
    background: var(--surface-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);
  }
  /* Recall: a cover in the theme's own surface colour, the words beneath invisible until shown. */
  .read.recall :global(:is(mark, .recall-answer):not(.shown)) {
    color: transparent;
    background: var(--surface-hover);
    border-radius: 3px;
    box-shadow: inset 0 0 0 1px var(--border);
    cursor: pointer;
    user-select: none;
  }
  .read.recall :global(:is(mark, .recall-answer):not(.shown) *) {
    color: transparent;
    visibility: hidden;
  }
  .read.recall :global(.recall-answer.shown) {
    background: var(--accent-subtle);
    border-radius: 3px;
  }
  .read.recall {
    cursor: default;
  }
  .recall-bar {
    position: sticky;
    bottom: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    margin-top: var(--space-3);
    background: var(--surface-elevated);
    border-top: 1px solid var(--border);
    color: var(--text);
    z-index: 5;
  }
  .recall-say {
    flex: 1 1 12rem;
    color: var(--text-muted);
    font-size: var(--text-sm);
  }
  .recall-bar button {
    min-height: 2.25rem;
    padding: 0 var(--space-3);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    font: inherit;
  }
  .recall-bar button.main {
    background: var(--accent);
    color: var(--accent-contrast);
    border-color: var(--accent);
  }
  .recall-bar button.quiet {
    border-color: transparent;
    color: var(--text-muted);
  }
  .recall-bar button:disabled {
    opacity: 0.55;
  }
  .mark-picker button {
    display: block;
    width: 100%;
    text-align: left;
    min-height: 2.25rem;
    padding: var(--space-1) var(--space-2);
    background: none;
    border: none;
    border-radius: var(--radius-sm);
    color: var(--text);
    font: inherit;
  }
  .mark-picker button:hover,
  .mark-picker button:focus-visible {
    background: var(--surface-hover);
  }
  .callout-opt {
    display: block;
    width: 100%;
    text-align: left;
    min-height: 2.25rem;
    padding: var(--space-1) var(--space-2);
    background: none;
    border: none;
    border-left: 3px solid var(--border);
    border-radius: var(--radius-sm);
    color: var(--text);
    font: inherit;
    text-transform: capitalize;
    cursor: pointer;
  }
  .callout-opt:hover {
    background: var(--surface-hover);
  }
  /* Each option carries its own accent, so the menu previews what the callout will look like. */
  .callout-opt.callout-note,
  .callout-opt.callout-info {
    border-left-color: var(--tint-a);
  }
  .callout-opt.callout-tip {
    border-left-color: var(--tint-b);
  }
  .callout-opt.callout-warning {
    border-left-color: var(--tint-c);
  }
  .callout-opt.callout-danger {
    border-left-color: var(--accent);
  }
  .callout-opt.callout-quote {
    border-left-color: var(--muted);
  }
  .slash-menu li {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    font-size: var(--text-sm);
    color: var(--text);
    cursor: pointer;
    overflow: hidden;
    white-space: nowrap;
  }
  .slash-menu li.active {
    background: var(--surface-hover);
  }
  /* The menu lists notes and assets together, so each row says which it is —
     that's what tells you whether you're about to embed or link. */
  .slash-type {
    flex: none;
    font-size: var(--text-xs);
    color: var(--text-subtle);
    text-transform: lowercase;
  }
  .slash-title {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* `((`: the highlight's words, then the note they are in (muted, text-legible: 4.5:1). */
  .slash-mark {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .slash-from {
    flex: none;
    max-width: 40%;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .slash-hint.says {
    color: var(--text-muted);
  }
  /* A non-interactive footer teaching the one modifier: Enter links, Shift+Enter embeds. */
  .slash-hint {
    cursor: default;
    margin-top: var(--space-1);
    padding-top: var(--space-1);
    border-top: 1px solid var(--border);
    color: var(--text-subtle);
    font-size: var(--text-xs);
  }
  .slash-hint:hover {
    background: none;
  }
  .slash-hint kbd {
    font-size: inherit;
  }
  /* ── Discussion ─────────────────────────────────────────────────────────────────────
     Deliberately quieter than the note body: this is commentary *about* the note, and it
     sits below it, so it must not compete with the thing it is about. */
  .backlinks {
    border-top: 1px solid var(--border);
    padding: var(--space-2) var(--space-5) var(--space-3);
  }
  .backlinks-head {
    margin-bottom: var(--space-2);
    font-size: var(--text-xs);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-subtle);
  }
  .backlinks-list {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }
  .backlink {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    max-width: 100%;
    padding: var(--space-1) var(--space-2);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    color: var(--text);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
  }
  .backlink:hover {
    border-color: var(--accent);
  }
  .backlink-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .discussion {
    border-top: 1px solid var(--border);
    padding: var(--space-2) var(--space-5) var(--space-4);
  }
  /* A discussion pane is the thread, so it has no top border (nothing above it to divide from). */
  .discussion.is-discussion {
    border-top: 0;
  }
  .disc-title {
    width: 100%;
    margin: 0 0 var(--space-2);
    padding: var(--space-1) 0;
    background: none;
    border: 0;
    border-bottom: 1px solid transparent;
    color: var(--text);
    font: inherit;
    font-size: var(--text-lg);
    font-weight: 600;
  }
  .disc-title:focus {
    outline: none;
    border-bottom-color: var(--accent);
  }
  .disc-toggle {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    padding: var(--space-2) 0;
    background: none;
    border: 0;
    color: var(--text-subtle);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
    text-align: left;
  }
  .disc-toggle:hover {
    color: var(--text);
  }
  .disc-caret {
    display: inline-block;
    transition: transform 120ms ease;
  }
  .disc-caret.open {
    transform: rotate(90deg);
  }
  .disc-count {
    margin-left: var(--space-1);
    padding: 0 0.4em;
    border-radius: 999px;
    background: var(--surface-hover);
    font-size: var(--text-xs);
  }
  .disc-msg {
    padding: var(--space-2) 0;
    border-top: 1px solid var(--border-subtle, var(--border));
  }
  .disc-meta {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-xs);
    color: var(--text-subtle);
  }
  .disc-reply {
    margin-left: auto;
    background: none;
    border: 0;
    color: var(--text-subtle);
    font: inherit;
    font-size: var(--text-xs);
    cursor: pointer;
  }
  .disc-reply:hover {
    color: var(--accent, var(--text));
    text-decoration: underline;
  }
  .disc-del {
    background: none;
    border: 0;
    color: var(--text-subtle);
    font: inherit;
    font-size: var(--text-xs);
    cursor: pointer;
  }
  .disc-del:hover,
  .disc-del.confirming {
    color: var(--danger, #e5484d);
    text-decoration: underline;
  }
  .disc-body {
    margin: var(--space-1) 0 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .disc-draft {
    color: var(--text-muted, #666);
  }
  .disc-working {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-top: var(--space-2);
    padding: var(--space-2) 0;
    color: var(--text-muted, #666);
    font-size: 0.9em;
  }
  .disc-spinner {
    width: 0.9em;
    height: 0.9em;
    border: 2px solid currentColor;
    border-top-color: transparent;
    border-radius: 50%;
    animation: disc-spin 0.8s linear infinite;
    flex: none;
  }
  @keyframes disc-spin {
    to {
      transform: rotate(360deg);
    }
  }
  .disc-working-text {
    font-style: italic;
  }
  .disc-working-elapsed {
    opacity: 0.7;
    font-variant-numeric: tabular-nums;
  }
  @media (prefers-reduced-motion: reduce) {
    .disc-spinner {
      animation-duration: 2.4s;
    }
  }
  .disc-compose {
    margin-top: var(--space-3);
  }
  .disc-replying {
    margin: 0 0 var(--space-1);
    font-size: var(--text-xs);
    color: var(--text-subtle);
  }
  .disc-cancel {
    background: none;
    border: 0;
    padding: 0;
    color: var(--text-subtle);
    font: inherit;
    font-size: var(--text-xs);
    text-decoration: underline;
    cursor: pointer;
  }
  .disc-compose-box {
    position: relative;
  }
  .disc-input {
    width: 100%;
    min-height: 3.5rem;
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-2, 6px);
    background: var(--surface);
    color: var(--text);
    font: inherit;
    resize: vertical;
  }
  .at-menu {
    position: absolute;
    left: var(--space-2);
    bottom: calc(100% + 2px);
    z-index: 20;
    margin: 0;
    padding: var(--space-1);
    list-style: none;
    min-width: 12rem;
    max-height: 12rem;
    overflow-y: auto;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-2, 6px);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.18);
  }
  .at-option {
    display: flex;
    align-items: center;
    gap: var(--space-1, 4px);
    width: 100%;
    text-align: left;
    padding: var(--space-1) var(--space-2);
    border: 0;
    border-radius: var(--radius-1, 4px);
    background: transparent;
    color: var(--text);
    font: inherit;
    cursor: pointer;
  }
  /* Active = the agent is running and can reply now (green); otherwise a past collaborator not
     currently running (red). Humans and old agents still appear — none are forgotten. */
  .at-dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--danger, #e5484d);
  }
  .at-dot.online {
    background: var(--success, #30a46c);
  }
  .at-option.active,
  .at-option:hover {
    background: var(--accent-soft, rgba(120, 140, 255, 0.18));
  }
  .disc-agent-notice {
    margin: var(--space-1) 0 0;
    font-size: 0.9em;
    color: var(--text-muted, #777);
  }
  /* The note's PR, shown inside its own discussion (conversation + proposal, one view). */
  .disc-pr {
    margin: var(--space-2) 0;
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-2, 6px);
    background: var(--surface-2, rgba(127, 127, 127, 0.06));
  }
  .disc-pr-head {
    margin: 0 0 0.25rem;
    font-size: var(--text-xs);
    color: var(--text-muted, #777);
  }
  /* Tappable command chips — one-tap on a phone, still typeable on a laptop. Wrap so they never
     overflow a narrow pane; a coarse pointer gets the app's larger touch target. */
  .disc-commands {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
    margin-top: var(--space-1);
  }
  .disc-cmd {
    min-height: 1.9rem;
    padding: 0 var(--space-2);
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface-hover);
    color: var(--text-muted, #777);
    font: inherit;
    font-size: var(--text-xs);
    cursor: pointer;
    white-space: nowrap;
  }
  .disc-cmd:hover {
    color: var(--text);
  }
  /* `/research` leads — the primary grounded-research profile. */
  .disc-cmd:first-child {
    color: var(--text);
    border-color: var(--accent, var(--border));
  }
  @media (pointer: coarse) {
    .disc-cmd {
      min-height: 2.4rem;
      padding: 0 var(--space-3);
    }
  }
  .disc-actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    justify-content: flex-end;
    margin-top: var(--space-1);
  }
  .disc-error {
    margin-right: auto;
    font-size: var(--text-xs);
    color: var(--danger, #dc2626);
  }
  .disc-send {
    /* 2.75rem is this app's touch target on a coarse pointer — same rule as every other
       primary control here, so a thumb can reach it on the phone. */
    min-height: 2.25rem;
    padding: 0 var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius-2, 6px);
    background: var(--surface-hover);
    color: var(--text);
    font: inherit;
    cursor: pointer;
  }
  .disc-send:disabled {
    opacity: 0.5;
    cursor: default;
  }
  @media (pointer: coarse) {
    .disc-send {
      min-height: 2.75rem;
    }
  }
  /* The quick row. Sticky at the bottom of the pane, which ends at the top of the keyboard
     (`--app-h`), so it rides just above it and takes its own line under the text. Five equal
     cells, each a 44px target, fit a 320px screen. */
  .quick-bar {
    position: sticky;
    bottom: 0;
    margin-top: auto; /* a short note: still at the bottom of the pane, not under its last line */
    z-index: 5;
    flex: none;
    display: grid;
    /* Six one-tap cells — dictate, record, add, … — at least 53 px each at 320 px. */
    grid-template-columns: repeat(6, 1fr);
    background: var(--surface);
    border-top: 1px solid var(--border);
  }
  .quick-bar > .fmt-color {
    display: grid;
  }
  .quick-btn {
    display: grid;
    place-items: center;
    min-height: 2.75rem;
    background: none;
    border: none;
    color: var(--text);
  }
  .quick-btn:active,
  .quick-btn[aria-expanded='true'] {
    background: var(--surface-hover);
  }
  .quick-btn svg {
    width: 1.4rem;
    height: 1.4rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  /* Reading column capped at the person's reading width (`--read-max`, set on the pane from
     `readingWidth.svelte.ts`: the text's measure plus this padding) and centred. */
  .read {
    width: 100%;
    max-width: var(--read-max, calc(var(--measure) + 2 * var(--space-5)));
    margin: 0 auto;
    padding: var(--space-4) var(--space-5) var(--space-6);
    box-sizing: border-box;
    color: var(--text);
    /* Fill the panel below the text, not just the text: `.panel` is a 100vh flex
       column, so without this a short note leaves a tall dead zone that looks
       like the note but isn't — double-clicking there would hit nothing. Basis
       stays `auto` so long content still sizes itself and the panel scrolls. */
    flex: 1 0 auto;
  }
  .loading,
  .err {
    padding: var(--space-5);
    color: var(--text-muted);
  }
  .err {
    color: var(--danger-fg);
  }
  /* **What may be wider than the text grows past the column, up to the pane** (Notion's full-width
     tables; the research's fifth convention): a table or a block of code is as wide as it needs,
     at least the text's width, at most the pane's, centred on the text, and scrolls sideways past
     that. A narrow one sits where it always did, flush with the text. */
  .read > :global(table),
  .read > :global(pre) {
    display: block;
    overflow-x: auto;
    box-sizing: border-box;
    width: max-content;
    min-width: 100%;
    max-width: calc(var(--pane-w, 100%) - 2 * var(--space-5));
    margin-left: 50%;
    translate: -50% 0;
  }
  /* Being written, the text keeps the width it reads at: no jump when a click opens the editor. */
  .editor-wrap :global(.cm-content) {
    box-sizing: border-box;
    width: 100%;
    max-width: var(--read-max, none);
    margin-inline: auto;
  }
</style>
