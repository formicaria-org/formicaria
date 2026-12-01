import type { ClockAnswer } from './appTime';
import type {
  WorkoutFile,
  Section,
  SectionSummary,
  DemotedField,
  Recoverable,
  Config,
  AssetStatus,
  BackupStatus,
  Board,
  CommitResult,
  EditEvent,
  GitAuth,
  FitReport,
  ImportCheck,
  ImportReport,
  ImportRules,
  KeptNote,
  LastCommit,
  DiscussionSummary,
  AssetBatch,
  NoteDetail,
  ObjectMeta,
  Highlight,
  PathCheck,
  ProposalDiff,
  ProposalContent,
  PullResult,
  ThreadView,
  RemoteProbe,
  VaultInfo,
  ThemeInfo,
  ViewInfo,
  ViewResult,
  ConflictInfo,
  DuplicateFamily,
  Unrecorded,
  LatestBackup,
  BackupRun,
  LogDays,
  HealthDays,
  HealthGuidance,
  HealthRecord,
  Tracker,
  RecentItem,
  ExerciseLibrary,
  Nutrients,
  Product,
  ProductFound,
  Recipe,
  Reminder,
  RecipeLibrary,
  WebRecipe,
  Routine,
  PlanLibrary,
  CoachAnswer,
  CoachFolded,
  CoachMatches,
  CoachWeekProgress,
  PlanPreview,
  PlanProfile,
  PlanProgress,
  PlanWatch,
  NoteDraft,
  FoodHit,
  FoodDetail,
  PackStatus,
  BrowserStatus,
} from './types';
import * as mock from './mock';
import { blobBase } from './blobBase';
import { isPhone } from './platform';
import { missed, reached } from './reachable.svelte';
import type { ShareStatus } from './remote';

// Two backends, one contract:
//   • Production browser (served by `fm-serve`) → the Rust commands over HTTP
//     (POST /api/<cmd>) against the real vault.
//   • `pnpm dev` / tests → an in-memory mock, so the UI stays developable with no
//     backend at all.
// `import.meta.env.PROD` is true only in the built bundle, so dev and tests hit
// the mock while the shipped bundle hits real data over HTTP.
// Is this bundle running inside the Tauri shell rather than a browser? Tauri v2 puts
// `__TAURI_INTERNALS__` on `window` before any of our code runs; `isPhone()` reads it.
//
// **The order matters, and it is the trap.** A Tauri build is `import.meta.env.PROD`, so
// without this branch *first* the app would take the HTTP path and `fetch('/api/…')` against a
// server that does not exist on the device. Same bundle, three backends, and the most specific
// one has to win.
//
// Read through `platform.ts` at call time rather than captured in a `const` here — see that file
// for why. The short version: as a `const` this branch could not be reached by any test, and it
// is the branch the phone actually runs.

// Resolved once, lazily: importing `@tauri-apps/api` at module scope would pull it into the
// web bundle, which never uses it.
let tauriInvoke: ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null = null;
/// Call a **real Tauri command** on the shell, and parse its reply.
///
/// Every command the mobile shell exposes returns a JSON *string*, so parsing belongs here rather
/// than in each caller — forgetting it hands back a `string` that type-checks as whatever was
/// asked for and then fails at the first property access (`meta.assets[0]` → "Cannot read
/// properties of undefined").
async function shellInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  if (!tauriInvoke) {
    const core = await import('@tauri-apps/api/core');
    tauriInvoke = core.invoke;
  }
  const text = (await tauriInvoke(cmd, args)) as string;
  return parseReply(cmd === 'fm' ? String(args.cmd) : cmd, args, text) as T;
}

/// The whole-notebook reads a refresh asks for, again and again, mostly getting the same answer.
const REREAD = new Set([
  'board',
  'agenda',
  'recent',
  'run_view',
  'proposals',
  'conflicts',
  'activity',
  'thread_roots',
]);
const lastReply = new Map<string, { text: string; value: unknown }>();

/// **The same answer is the same object** (2026-10-18). A refresh follows every backup and every
/// save, and almost always reads back exactly what is already on screen; parsed afresh, it was a
/// new object every time, and the views drew it all again — on a phone, the stutter. For the reads
/// above, a reply whose text is the one last seen for the same question hands back the object
/// parsed then, so nothing downstream sees a change, and the parse itself is skipped. Callers must
/// treat these replies as read-only — none writes into them.
export function parseReply(name: string, args: unknown, text: string): unknown {
  if (!text) return undefined;
  if (!REREAD.has(name)) return JSON.parse(text);
  const key = `${name} ${JSON.stringify(args)}`;
  const last = lastReply.get(key);
  if (last && last.text === text) return last.value;
  const value = JSON.parse(text);
  lastReply.set(key, { text, value });
  return value;
}

/// The ordinary path: **one Rust command, `fm`**, taking a dispatch name and the same JSON body
/// the HTTP path posts, because the wire contract already is "name plus JSON". The shell forwards
/// it straight to `fm_app::dispatch`, so there is one command surface and not two.
///
/// `fm_ingest` is the single deliberate exception — it exists because Android cannot carry bytes
/// through `dispatch`'s argument JSON, so it is a real second command and is called with
/// `shellInvoke` directly. Sending it through here made it `dispatch("fm_ingest")`, which came
/// back "unknown command: fm_ingest" — the dispatcher rightly saying it has no such thing.
function nativeInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  return shellInvoke<T>('fm', { cmd, args });
}

/** Commands this page is waiting on (`whenSettled`). */
let flying = 0;

/** **Resolves once this page has stopped waiting on the server** — no command in flight for two
 *  frames running, so a read that leads to another (Home's cards after Home) counts as one wait —
 *  or after `max` ms, whichever is first. The shell draws the next view behind the current one and
 *  shows it when this resolves (2026-12-01): a step between views shows the view, not its loading. */
export function whenSettled(max: number): Promise<void> {
  return new Promise((done) => {
    const stop = setTimeout(done, max); // also when frames are paused (a tab in the background)
    let calm = 0;
    const look = () => {
      calm = flying === 0 ? calm + 1 : 0;
      if (calm >= 2) {
        clearTimeout(stop);
        done();
      } else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

async function invoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  flying++;
  try {
    const out = await transport<T>(cmd, args);
    reached();
    return out;
  } catch (e) {
    // **A `TypeError` from here means nothing answered.** `fetch` rejects with one when it cannot
    // reach the server at all, and *resolves* — non-ok — when the server answered and refused. So
    // the two situations arrive by different routes, and only the first means "the app on this
    // computer has stopped, restart it". An error status is proof of life and clears the count.
    //
    // Noticed here rather than in `http` so it covers all three transports, and once rather than
    // in each of the several dozen callers that swallow their own failures — which is why issue #2
    // had no witness but a raw `String(e)` in one note pane.
    if (e instanceof TypeError) missed();
    else reached();
    throw e;
  } finally {
    flying--;
  }
}

function transport<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  if (isPhone()) {
    return nativeInvoke<T>(cmd, args);
  }
  if (import.meta.env.PROD) {
    return http<T>(cmd, args);
  }
  return mock.handle<T>(cmd, args);
}

/// Set once any command comes back `401`. Read by `App.svelte` to swap the whole app for the
/// pairing screen — see `http` below for why this is a flag and not a thrown error.
export let needsPairing = false;
let onPairingNeeded: (() => void) | undefined;

/// Let the shell hear about it immediately rather than on its next poll.
export function onNeedsPairing(f: () => void): void {
  onPairingNeeded = f;
}

/// After a successful pairing the cookie exists, so the flag has to be cleared or the screen
/// would persist over a working app.
export function clearPairingFlag(): void {
  needsPairing = false;
}

// POST /api/<cmd> with camelCase args (fm-serve maps them to the Rust snake_case
// params). resolve_asset returns raw bytes (an ArrayBuffer); void commands return
// an empty body.
/// **This tab's identity, for the shutdown watchdog.** In memory only, never stored: a persisted id
/// would make two tabs of the same browser one tab, and closing either would read as closing both.
const TAB_ID = (() => {
  try {
    return crypto.randomUUID();
  } catch {
    // Older WebViews, and any context without a secure origin.
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
})();

/// **Tell the server this tab is going.** The watchdog otherwise waits 90 seconds before giving up
/// on a tab it can no longer hear — long on purpose, because a backgrounded tab's timers are
/// throttled to about once a minute and killing the app under someone still using it is the worse
/// failure. A tab that is *closing* can simply say so, which is better evidence than silence.
///
/// `sendBeacon` because it survives the page going away, where `fetch` is cancelled. It cannot set
/// headers, so the id travels in the query.
export function sayGoodbye(): void {
  try {
    navigator.sendBeacon(`/api/bye?tab=${encodeURIComponent(TAB_ID)}`);
  } catch {
    /* best effort: the 90-second window is still there behind this */
  }
}

async function http<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const res = await fetch(`/api/${cmd}`, {
    method: 'POST',
    // The tab id rides every command, which is how the server learns this tab exists at all — and
    // how a reload re-registers before the goodbye it just sent can matter.
    headers: { 'content-type': 'application/json', 'x-formicaria-tab': TAB_ID },
    body: JSON.stringify(args),
  });
  // **401 is the one status with a meaning rather than a message**: this device has not paired,
  // or its token was revoked. It is raised as a flag rather than thrown to each caller because
  // *every* command gets it at once — the answer is a whole screen, not an error banner on
  // whichever query happened to fire first.
  if (res.status === 401) {
    needsPairing = true;
    onPairingNeeded?.();
  }
  if (!res.ok) throw new Error((await res.text()) || res.statusText);
  if (cmd === 'resolve_asset') return (await res.arrayBuffer()) as T;
  const text = await res.text();
  return parseReply(cmd, args, text) as T;
}

// Argument keys are camelCase; fm-serve maps them to the Rust snake_case params
// (groupBy -> group_by). The single-word ones pass through unchanged.
export const getBoard = (groupBy: string) => invoke<Board>('board', { groupBy });
export const getAgenda = () => invoke<ObjectMeta[]>('agenda');
export const getNote = (id: string) => invoke<NoteDetail | null>('get', { id });
/** How a backlog of attachments would be sent, in steps. Local and read-only — a walk of the blob
 *  store against the vault's own limit — so it is free to ask before offering the choice. */
export const assetBatches = (vault = '', budget = 16_000_000) =>
  invoke<AssetBatch[]>('asset_batches', { vault, budget });
// `vault` is the audience the new note joins — empty means the default vault, an
// unknown name is refused server-side (the create-side twin of `ingestFile`).
export const capture = (body: string, vault = '') => invoke<ObjectMeta>('capture', { body, vault });
/** Answers the value it replaced (`null` when there was none), in the form `setProperty` reads back —
 *  which is what lets undo set it again. */
export const setProperty = (id: string, key: string, value: string) =>
  invoke<{ previous: string | null } | undefined>('set_property', { id, key, value });
// `base` is the **`version`** — the content hash of the body you last saw (`ObjectMeta.version`),
// *not* the `updated` stamp. The new one comes back, and you hold it for the next write. That
// round trip is the **lost-update guard**: an editor open across someone else's pull would
// otherwise save its pre-merge text straight over the merge. Send `''` to opt out (nothing in
// the app does).
//
// This comment used to say `updated`, and two conflict handlers in `NotePanel.svelte` believed
// it. A stamp never equals a hash, so once they had conflicted they conflicted forever and the
// note stopped reaching disk entirely. The field is `version` — keep it that way here, because
// this line is what callers read.
/** **Where a piece goes** (`actions.rs`): into a note (at its end, or `after:<heading>`), or a new
 *  note with a title, on a shelf. */
export type PutTo = { note: string; at?: string } | { new: { title: string; shelf?: string } };
/** **Put a piece into a note** — the one way content moves in, whether or not the note is open. */
export const put = (to: PutTo, md: string, base = '') =>
  invoke<{ id: string; version?: string }>('put', { to, md, base });
/** What formicaria can do, declared once (`actions.rs`): the same table for the screen and the
 *  assistant. */
export interface ActionSpec {
  key: string;
  label: string;
  takes: string;
  makes: string;
  runs: 'server' | 'hand-off' | 'open';
  agent: 'off' | 'propose' | 'act';
}
export const actions = () => invoke<ActionSpec[]>('actions');
/** **⋯ → History**: a note's versions from its vault's git, newest first. */
export const noteHistory = (id: string, limit = 50) =>
  invoke<{ commit: string; author: string; time: string }[]>('note_history', { id, limit });
/** One version of a note: its file and its body, or nulls when it did not exist there. */
export const noteVersion = (id: string, commit: string) =>
  invoke<{ text: string | null; body: string | null }>('note_version', { id, commit });
/** **⋯ → Export → Markdown**: the note's own file. */
export const noteFile = (id: string) =>
  invoke<{ text: string; title: string | null }>('note_file', { id });
/** **The library's sections** (the shell, P1): what a person navigates, from the shipped `.kind` files. */
export const sections = () => invoke<Section[]>('sections');
/** Per section, how many notes it holds and its newest. */
/** Per section, its count and newest; `hidden` vaults are left out (the rail's vault chooser). */
export const sectionSummary = (hidden: string[] = [], days?: number) =>
  invoke<SectionSummary[]>('section_summary', days ? { hidden, days } : { hidden });
/** The notes carrying a tag, newest first (the Home note: `home`). */
export const tagged = (tag: string, limit = 50) => invoke<ObjectMeta[]>('tagged', { tag, limit });
/** **The journal** (Home, 2026-11-23): notes tagged `journal` titled with a day, newest day first,
 *  from `onOrBefore` (`YYYY-MM-DD`, inclusive) back. */
export const journal = (onOrBefore: string, limit = 14) =>
  invoke<ObjectMeta[]>('journal', { on_or_before: onOrBefore, limit });
/** A section's notes, newest first: what its list, table and gallery views draw. */
export const sectionNotes = (key: string, limit = 500) =>
  invoke<ObjectMeta[]>('section_notes', { key, limit });
/** **The change stream** (`/api/changes`): `onChange(generation)` each time the vaults move, from any
 *  tab, device, the add-on or a put. Only where the app talks to its server over HTTP (not inside the
 *  phone app, not in tests). Answers a stop. */
export function listenChanges(onChange: (generation: number) => void): () => void {
  if (isPhone() || !import.meta.env.PROD || typeof EventSource === 'undefined') return () => {};
  // **One stream per page, however many listen** (2026-11-22, the shell): each part of the page
  // opening its own `EventSource` held one of the browser's six connections to the server each, and
  // with two tabs open every other request waited for good ("Reading configuration…" forever).
  listeners.add(onChange);
  if (!stream) {
    stream = new EventSource('/api/changes');
    stream.onmessage = (e) => {
      try {
        const m = JSON.parse(e.data) as { generation?: unknown; save?: unknown };
        // **Write what is typed, now**: the program or the browser is about to restart for an update.
        // The same event the updater raises in its own page (`updater.svelte.ts`'s `SAVE_NOW`).
        if (m.save === true) window.dispatchEvent(new CustomEvent('fm-save-now', { detail: [] }));
        const g = m.generation;
        if (typeof g === 'number') for (const l of [...listeners]) l(g);
      } catch {
        /* a line that is not ours */
      }
    };
  }
  return () => {
    listeners.delete(onChange);
    if (!listeners.size && stream) {
      stream.close();
      stream = null;
    }
  };
}
let stream: EventSource | null = null;
const listeners = new Set<(generation: number) => void>();
export const updateBody = (id: string, body: string, base = '') =>
  invoke<string>('update_body', { id, body, base });
// Destructive: unlink the note's file + index rows. Named `deleteNote` because
// `delete` is a reserved word; the wire command is still `delete`.
//
// Answers what was deleted — the note's file and its notebook — so undo can put it back with
// `restoreNote`. The text goes only to the person who just deleted it.
export type DeletedNote = { id: string; vault: string; file: string };
export const deleteNote = (id: string) => invoke<DeletedNote>('delete', { id });
/** **A note left as it came is not kept** (2026-10-27): deletes it only if the file holds nothing —
 *  no text, title or property. The server decides, against the file. */
/** **Keep a page as a note** (`clip_save`): the page read (`lib/web/read.ts`, `buildClip`), with a copy. */
/** **One file of a web page** being saved (the phone; `inline.ts`): its type and bytes, or null. */
export const webResource = (url: string, page: string) =>
  invoke<{ type: string; base64: string } | null>('web_resource', { url, page });
export const clipSave = (c: {
  url: string;
  title: string;
  body: string;
  tags: string[];
  props: Record<string, unknown>;
  bibtex: string;
  snapshot: string;
}) => invoke<{ id: string }>('clip_save', c);
export const discardIfBlank = (id: string) =>
  invoke<{ discarded: boolean }>('discard_if_blank', { id });
/** Put a deleted note back. Refused if a note with that id exists again. */
export const restoreNote = (vault: string, file: string) =>
  invoke<ObjectMeta>('restore_note', { vault, file });
/** One row of *Recently deleted*, read from the notebook's own history. */
export type DeletedRow = { id: string; vault: string; title: string; author: string; time: string };
export const deletedNotes = (days = 30) => invoke<DeletedRow[]>('deleted_notes', { days });
export const restoreDeleted = (vault: string, id: string, days = 30) =>
  invoke<ObjectMeta>('restore_deleted', { vault, id, days });
export const search = (query: string) => invoke<ObjectMeta[]>('search', { query });
export const recent = () => invoke<ObjectMeta[]>('recent');
// The collaboration read-model: who last edited each note, and when, from each vault's git log,
// aggregated newest-first. One command behind the "edited by" labels, the activity stream, and
// the contributor filter — git already knows, we only read.
export const activity = () => invoke<EditEvent[]>('activity');

// Discussion, as notes: one message = one file, ULID-named, in the vault of the note it is
// about. There is no `vault` argument — a reply joins the target's audience, which is not a
// choice to leave to a UI.
//
// `reply` takes the note OR another message: replying to a message re-roots to the same
// discussion server-side, so the natural "reply to this comment" gesture cannot create a
// thread nothing can reach.
/** The device a message is written on, kept in it: `@Myrme` is answered by this device's assistant
 *  only, so a message that syncs to a phone and a computer is answered once (2026-10-18). A paired
 *  tablet writes through the computer, whose assistant is the one that answers it. It is the name
 *  set in Settings when one was (learned from `agent_status`), else `phone` or `laptop`. */
let deviceName: string | null = null;
function rememberDevice(d?: string | null) {
  if (d) deviceName = d;
}
export const thisDevice = () => deviceName ?? (isPhone() ? 'phone' : 'laptop');
/** For tests, which play a phone and a computer in one process: forget what was learned. */
export const forgetDevice = () => {
  deviceName = null;
};
export const reply = async (id: string, body: string) => {
  // The first message of a session waits to learn this device's name, so a renamed device never
  // stamps the default — which its own Myrme would then not answer.
  if (deviceName === null) await agentStatus().catch(() => undefined);
  return invoke<ObjectMeta>('reply', { id, body, device: thisDevice() });
};
export const thread = (id: string) => invoke<ThreadView>('thread', { id });

// **Every thread's message count, in one pass.** The feed needs to say "3 replies" per post, and
// `thread()` is a whole-corpus read (`fm-app/tests/perf.rs`) — so one per row would be thirty
// corpus scans behind one mutex, each parking the phone's JS thread. This returns `{id, count}`
// for every root at once, which is why a count is affordable and opening one is the thing that
// costs. Already what the study agent watches, so it covers note comment threads too.
export const threadRoots = () => invoke<{ id: string; count: number }[]>('thread_roots');

// A first-class discussion: a note that is the root of its own thread (`thread_of` points at
// itself). Created explicitly — `create_discussion` writes the self-anchor, which `set_property`
// refuses, the same way `reply` (not `set_property`) writes a message's pointers. `vault` is the
// audience it joins; empty means the default.
export const createDiscussion = (title: string, vault = '') =>
  invoke<ObjectMeta>('create_discussion', { title, vault });

/** Every first-class discussion across vaults, most-recently-active first — the Discussions view's
 *  feed. Each carries its root note (title + vault), a message count, and the participants (git
 *  authorship). Comment threads hanging off an ordinary note are deliberately not here — those stay
 *  with their note. */
export const discussions = () => invoke<DiscussionSummary[]>('discussions');

/** Notes that link **to** `id` — "what links here" (a `note:` mention or an `![](note:id)` embed).
 *  Derived by scanning bodies, not indexed; newest-updated first. */
export const backlinks = (id: string) => invoke<ObjectMeta[]>('backlinks', { id });

/** **Highlights, for the editor's `((`** (`decisions.md` 2026-11-29): every `==words==` in the
 *  notes, those in `near` (the notes open beside) first. Asked once when `((` is typed, then
 *  filtered as the person types. A scan, like `backlinks`. */
export const highlights = (near: string[], limit = 200) =>
  invoke<Highlight[]>('highlights', { near, limit });

/** Notes whose `review` day has come (`today` as `YYYY-MM-DD`), the longest-waiting first. */
export const reviews = (today: string) => invoke<ObjectMeta[]>('reviews', { today });

/** Every note tagged `template` — the "New from template" list, most-recently-touched first. A
 *  template is just a tagged note; tag one to make it a starting point, untag to unmake it. */
export const templates = () => invoke<ObjectMeta[]>('templates');

/** **Stop showing me this vault.** Unregisters it: dropped from the live set and from the vault
 *  list on disk. **It never deletes a file** — "forget" and "destroy" are different verbs and only
 *  one is reversible, so the worst case of a mistaken click is retyping a path. The answer says how
 *  many notes were left behind and where, so "removed" cannot be read as "erased".
 *
 *  The fourth verb the vault list needed: three commands created a vault and none removed one, which
 *  on the phone left an auto-created empty vault nobody could get rid of from inside the app. */
/** Vault folders on this device that nothing in the list points at — the answer to a vault removed
 *  by mistake, and to a fresh install over an existing folder. Empty on a desktop. */
export const recoverableVaults = () => invoke<Recoverable[]>('recoverable_vaults', {});

/** What moving a vault's folder there would do, or why it cannot — asked as the folder is typed
 *  (`decisions.md#vault`, 2026-10-15). The server owns `ok`, exactly as with `check_path`. */
export interface MoveCheck {
  ok: boolean;
  problem: string | null;
  from?: string;
  to?: string;
  files?: number;
  bytes?: number;
}
export const checkMoveVault = (vault: string, path: string) =>
  invoke<MoveCheck>('check_move_vault', { vault, path });

/** Move a vault's folder, keeping its name, its place in the list (the default stays the default)
 *  and its settings. On one disk a rename; across disks a copy checked byte for byte before the old
 *  folder is removed. A failure leaves the vault where it was. */
export interface Moved {
  vault: string;
  from: string;
  to: string;
  copied: boolean;
  files: number;
  bytes: number;
  oldRemoved: boolean;
  note: string | null;
  vaults: VaultInfo[];
}
export const moveVault = (vault: string, path: string) =>
  invoke<Moved>('move_vault', { vault, path });

export const forgetVault = (name: string) =>
  invoke<{
    forgotten: string;
    path: string;
    notes: number;
    remote: string | null;
    vaults: VaultInfo[];
  }>('forget_vault', { name });

/** Notes that came back from a merge in conflict, **each with its kind**.
 *
 *  Git is asked first (it is what actually blocks every commit in the vault, and the only thing that
 *  knows *how* the two sides disagreed); the body-marker scan is unioned in for notes whose index
 *  entry git has settled but whose text still carries markers. `has_markers === false` means editing
 *  the note is not a resolution — see `resolveConflict`. */
export const conflicts = () => invoke<ConflictInfo[]>('conflicts');

/** Resolve a conflict by keeping a side. **The only resolution that exists for a delete/modify**:
 *  one side has no file, so there is no text to fix. Finishes the merge when it was the last one —
 *  otherwise `MERGE_HEAD` would stand with nothing left to resolve, and a standing `MERGE_HEAD` is
 *  exactly what makes every commit in the vault refuse. */
export const resolveConflict = (vault: string, path: string, keep: 'theirs' | 'mine' | 'edited') =>
  invoke<{ resolved: string }>('resolve_conflict', { vault, path, keep });

/** Notes that are byte-for-byte the same note, grouped. A read: it names what pruning *would*
 *  remove and changes nothing. Grouped by body, because copies differ in `id` and `created`. */
export const duplicates = () => invoke<DuplicateFamily[]>('duplicates');

/** Remove the extra copies in one vault, keeping the oldest of each family.
 *
 *  **Refused while any copy is still outside git history**, because deleting an untracked note is
 *  unrecoverable while deleting a tracked one is a `git checkout` away. Record first, prune second —
 *  the backend enforces that order rather than trusting a caller to remember it. */
export const pruneDuplicates = (vault: string) =>
  invoke<{ removed: number; kept: number }>('prune_duplicates', { vault });

/** Fields two devices set differently, where the merge kept both — the winner in the field and the
 *  loser in a `conflict-<field>` key beside it.
 *
 *  **The surface the demotion ruling is conditional on** (`decisions.md`, 2026-09-07): keeping the
 *  loser is only *not* resolution by fiat for as long as a person can see it and promote it in a
 *  tap. Stateless, so it is right after a restart and on the other device: the disagreement lives in
 *  the note's own frontmatter, not in anything this app remembers. */
export const demoted = () => invoke<DemotedField[]>('demoted');
export type { DemotedField };

/** Notes a merge brought back after the other device deleted them — still present, per vault.
 *
 *  **The persistent half of `outstanding.md` §2.12.** A resurrection used to be reported in one
 *  step line and one dismissible banner, both gone by the next screen, for a decision the app made
 *  on the user's behalf. This reads it back out of the merge commits that did it, so the answer
 *  survives a restart, a fresh clone, and the device that never ran the merge at all.
 *
 *  Derived, not stored — like `unrecorded` over `git status` and `demoted` over frontmatter. §2.12
 *  assumed a chip here would need state of its own; it does not. */
export const keptNotes = () => invoke<KeptNote[]>('kept_notes');

/** "I have looked at these" — moves a **per-device** watermark to the current history.
 *
 *  Per device because the two devices are not asking the same question: one kept a note it was
 *  editing, the other had deleted it and gets it back without ever running a merge. Acknowledging
 *  on one must not answer for the other. */
export const keptSeen = () => invoke<{ seen: boolean }>('kept_seen');
export type { KeptNote };

/** When each vault last saved anything, in epoch **seconds** — `null` where nothing ever has.
 *
 *  **Its own call, and cheap on purpose.** `backupStatus` carries the rest of a vault's git
 *  standing but costs a network `ls-remote` per vault and is polled in production only; this is a
 *  local `git log -1`, so the answer is there offline, on a phone, the moment the app opens. Which
 *  matters because the thing it reports is *silence*: two notes froze a vault for thirty-nine days
 *  and no surface anywhere said how long it had been. */
export const lastCommits = () => invoke<LastCommit[]>('last_commits');
export type { LastCommit };

/** Notes on disk that git does not have, per vault — what the app forgot it wrote.
 *
 *  `commit_all` stages only the paths the app remembers writing, and that memory dies with the
 *  process, so every note written before the last restart was permanently unstageable and nothing
 *  said so. This is how it gets said. */
export const unrecorded = () => invoke<Unrecorded[]>('unrecorded');

/** Record them. Explicit, never on a timer: it stages files the app does not remember writing, which
 *  is a decision for a person rather than a five-second debounce. */
export const recordUnrecorded = (vault: string) =>
  invoke<{ committed: boolean; notes: number; reason?: string }>('record_unrecorded', { vault });

/** Every open proposal across vaults — the notes carrying a well-formed `proposes: branch:<name>`,
 *  newest first. The Collaboration surface's feed.
 *
 *  A store query like `recent`, **not** a per-vault git read: it lists the proposal *notes* that
 *  exist. Whether each branch is still open, merged, or gone is derived from git elsewhere — a
 *  proposal naming a branch that no longer resolves is still listed, because the discussion
 *  outlives the branch. Returns plain `ObjectMeta`; branch/base/status badges arrive with the
 *  deferred diff surface. */
export const proposals = () => invoke<ObjectMeta[]>('proposals');

/** The local study-assistant on/off setting — a per-device *launcher* setting (served by fm-serve,
 *  not a vault command). When on, the agent (a small local model that reads your notes and answers
 *  in discussions) auto-starts with formicaria and stops when you close it; off is pure, super-light
 *  formicaria. Takes effect at the next launch. */
/** `enabled` is the stored preference; **`installed` is whether it can actually run here.** The two
 *  used to be conflated, so the switch reported success on a machine with no assistant at all.
 *
 *  `why` is what to print when it cannot: the causes are different (this OS is not there yet / the
 *  stack was never shipped here / `bash` is missing) and want different answers from the reader, so
 *  a bare "not available" is a dead end. Empty when `installed`.
 *
 *  `transcribe_available` is the **sub**-capability: whisper is a separate runtime, and without it
 *  the audio toggle stored a preference and transcribed nothing. */
export const agentStatus = () =>
  invoke<AgentStatus>('agent_status').then((st) => {
    rememberDevice(st.device);
    return st;
  });
type AgentStatus = {
  enabled: boolean;
  transcribe: boolean;
  installed: boolean;
  why: string;
  transcribe_available: boolean;
  /** Not here yet, but downloadable on this platform. False alongside `transcribe_available`
   *  means upstream publishes no build — nothing the user can do. */
  transcribe_fetchable: boolean;
  /** Whether the model and runtime are already here — the difference between "turn it on" and
   *  "download a few gigabytes, then turn it on". */
  provisioned: boolean;
  /** What removing the model would free, in bytes — so the control can name the figure. */
  provisioned_bytes: number;
  /** A first-enable download in flight, or how the last one ended; null when idle. `total` is
   *  null where the server sends no length, and the line must then say bytes rather than invent
   *  a percentage. */
  /** The model this device runs, when one is here. */
  model?: string | null;
  /** A newer model that came with an app update, offered and never fetched unasked: what it is,
   *  what accepting downloads (weights and image reader together), and what it would replace. */
  update?: {
    name: string;
    bytes: number | null;
    license: string | null;
    replaces: string | null;
  } | null;
  /** The model on this device is no longer listed by this version, so it cannot be started and
   *  the offer is the only way forward. */
  unsupported?: boolean;
  /** `restart` is a newer model fully downloaded on a computer: it takes over at the next
   *  launch. */
  provisioning: {
    stage: 'runtime' | 'model' | 'projector' | 'ready' | 'restart' | 'failed';
    done: number;
    total: number | null;
    error: string | null;
  } | null;
  /** This device's name for its Myrme — what the messages written here are stamped with. */
  device?: string;
  /** Better listening (2026-10-18): the larger speech model, chosen per device, and what choosing
   *  it downloads — `null` when the catalogue offers no such choice. */
  listening_better?: boolean;
  listening_better_bytes?: number | null;
};

/** Name this device's Myrme ("office desktop"); it applies when the assistant next starts. Answers
 *  the word kept (`office-desktop`), which `@Myrme-<word>` then asks (2026-10-18). */
export const setAssistantName = (name: string) =>
  invoke<{ device: string }>('set_assistant_name', { name }).then((r) => {
    rememberDevice(r.device);
    return r.device;
  });
/** Turn the assistant on or off.
 *
 *  `model` and `vision` matter only on a first enable, when nothing is provisioned yet: they say
 *  which catalogued model to fetch and whether to also fetch the projector that lets it read
 *  images. Both are ignored once the stack is on the machine. */
export const setAgent = (enabled: boolean, model?: string, vision = false) =>
  invoke<{ ok: boolean }>('set_agent', { enabled, model, vision });

/** Answer the offer of a newer assistant model. No argument downloads it (the model in use keeps
 *  working meanwhile); `dismiss` records "not now" so the offer is not repeated until the model
 *  changes again; `cancel` stops a download under way without turning the assistant off. */
export const updateAgentModel = (answer: { dismiss?: boolean; cancel?: boolean } = {}) =>
  invoke<{ ok: boolean }>('update_agent_model', answer);

/** Delete the downloaded model and runtime, freeing the disk they use. Turns the assistant off
 *  first — deleting files under a running model leaves it serving from unlinked inodes. Answers how
 *  many bytes it freed; refuses (409) on a source checkout, where those files are the developer's. */
export const removeAgentModel = () => invoke<{ freed: number }>('remove_agent_model');

/** What the first-enable screen offers: every catalogued model, its download size and licence. */
export const agentModels = () =>
  invoke<
    {
      name: string;
      bytes: number | null;
      license: string | null;
      vision: boolean;
      mmproj_bytes: number | null;
      default: boolean;
      /** On a phone: the few words its chooser shows ("Faster", "More accurate, slower"). */
      label?: string | null;
      /** On a phone: the model running there now. */
      running?: boolean;
    }[]
  >('agent_models');
/** On a phone, switch the assistant to another of its models: downloaded beside the one in use,
 *  which keeps working until the new one is ready. Progress is `agent_status().provisioning`. */
export const chooseAgentModel = (name: string) =>
  invoke<{ ok: boolean }>('choose_agent_model', { name });
/** The "Audio transcription" sub-setting: when on, the assistant loads a local whisper runtime so
 *  `/transcribe` (and the Transcribe-audio action) work. Like the on/off above, it takes effect at the
 *  next assistant start, and needs the runtime staged (`pixi run fetch-whisper`). */
export const setTranscribe = (transcribe: boolean) =>
  invoke<{ ok: boolean }>('set_transcribe', { transcribe });

/** Choose better or everyday listening; the chosen speech model is fetched and used when the
 *  assistant next starts. */
export const setListening = (better: boolean) =>
  invoke<{ ok: boolean }>('set_listening', { better });

/** What the study agent is doing *right now* in a discussion — a transient, in-memory status served
 *  by fm-serve (not a vault command), so the discussion view can show a live "working…" wheel with
 *  the current pipeline stage (`searching the web`, `thinking`) and elapsed seconds, and hide it the
 *  instant the reply lands or a timeout clears it. Degrades to inactive where the endpoint is absent
 *  (the mobile shell has no agent yet), so it never throws in a caller's poll loop. */
export type AgentActivity = {
  active: boolean;
  stage?: string;
  question?: string;
  elapsed_secs?: number;
  /** The reply so far, while it is written (Myrme's contract 1.9). */
  draft?: string;
};
export const agentActivity = (discussion: string) =>
  invoke<AgentActivity>('agent_activity_poll', { discussion }).catch(
    () => ({ active: false }) as AgentActivity,
  );

/** The study agents that are alive right now (by `@name`), served by fm-serve's presence registry.
 *  Powers the `@`-picker and the "assistant is offline" warning. Empty where the endpoint is absent
 *  or nobody is running, so callers never throw. */
export const onlineAgents = () =>
  invoke<{ agents: string[] }>('agents', {})
    .then((r) => r.agents ?? [])
    .catch(() => [] as string[]);

/** Propose a change to an existing note. The change lands on a `proposal/<id>` branch (never `main`)
 *  and a proposal note records it for the Collaboration view; a person reviews and merges it. It is
 *  **refused, never truncated**, when it exceeds the target vault's guardrails (`vault.json` →
 *  `proposals`: max files/size per proposal, max open count/size per vault). Returns the proposal
 *  note. This is also the single write path the study agent uses — it can only ever edit one note. */
/** Record what may be done with a vault's review record. Two independent answers — omitting one
 *  leaves it as it was, so a UI can offer them as separate switches without either implying the
 *  other. Host-bound: a paired device may not answer this for the machine that owns the vault. */
export const setSupervision = (vault: string, next: { collect?: boolean; publish?: boolean }) =>
  invoke<VaultInfo[]>('set_supervision', { vault, ...next });

/** `props` (optional) corrects the proposal's details — `start`/`due`/`location`/`title` — over the ones it
 *  was made with; any it does not name are kept. */
export const createProposal = (
  id: string,
  body: string,
  why?: string,
  kind?: string,
  props?: { start?: string; due?: string; location?: string; title?: string },
) => invoke<ObjectMeta>('create_proposal', { id, body, why, kind, props });

/** Record that a proposal was actually put in front of a person.
 *
 *  Without it, "the reviewer read this and left it" and "nobody ever opened it" are the same
 *  absence — and they mean opposite things about the model's output. Idempotent and best-effort:
 *  the first viewing is the one that means anything, and failing to note it must never break the
 *  screen it is reporting about. */
export const proposalShown = (id: string) => invoke<void>('proposal_shown', { id });

/** The read half of review: a proposal's change as a unified diff against `main`, plus the files it
 *  touches. `exists: false` (empty diff) is the normal answer for a proposal whose branch is merged
 *  or gone — the note outlives its branch, so this reports "nothing to show", never an error. */
export const proposalDiff = (id: string) => invoke<ProposalDiff>('proposal_diff', { id });

/** The id of a note's current OPEN proposal (its PR), or null. Lets a note's own view show its PR —
 *  the diff + Accept/Reject — beside the discussion, since a proposal has no separate discussion. */
export const proposalFor = (noteId: string) =>
  invoke<string | null>('proposal_for', { id: noteId });

/** The proposed note behind a proposal — host id, title, and the proposed body on the branch — so the
 *  review can SHOW and EDIT it. Saving an edit goes back through `create_proposal` (rebasing the branch
 *  on the current note), which also resolves a stale conflict. Null when the branch is gone. */
export const proposalContent = (id: string) =>
  invoke<ProposalContent | null>('proposal_content', { id });

/** The write half of review — accept a proposal by merging its branch into `main`. The GUI's merge
 *  button, since a UI-only user has no `git merge`. `'merged'` = landed on main (branch deleted);
 *  `'conflicted'` = could not merge cleanly, so it was aborted and main left untouched; `'already_gone'`
 *  = the branch was already merged/deleted (pressing Accept twice). Fail-closed: never leaves a
 *  half-merged tree. */
export const acceptProposal = (id: string) =>
  invoke<{ outcome: 'merged' | 'conflicted' | 'already_gone' }>('accept_proposal', { id });

/** Reject a proposal — the GUI's "Reject" button. Deletes the proposal's branch (local + remote) and
 *  the proposal note; **main is never touched**, so the worst case of a mistaken reject is a proposal
 *  you re-run. The safe inverse of Accept. */
/** `why` is the reviewer's own sentence about what they changed, and it is OPTIONAL on purpose: a
 *  required prompt produces satisficing rather than reasons, and a skipped one is itself a signal.
 *  It becomes the commit body on a proposal, and — since a rejection writes no commit and the
 *  rejected text never reaches `main` — the proposal note's only record of why on a reject. */
export const rejectProposal = (id: string, why?: string) =>
  invoke<void>('reject_proposal', { id, why });

/** Notes nothing has touched since `since` (a git `--since` value), oldest first.
 *
 *  **Derived from git, stored nowhere** — there is no `stale:` property to keep true, and the
 *  threshold is this argument rather than a setting on disk. A vault with no history is
 *  skipped rather than reported as entirely stale: "no evidence" and "old" are different
 *  answers. */
export const staleNotes = (since = '') => invoke<ObjectMeta[]>('stale', { since });

// Copy a note into another vault. Restrictive by default: only the prose travels —
// links & attached files are stripped, so the copy can never point at anything outside
// its new audience. `withAssets` opts in to carrying the first-degree files *into* the
// target so it is self-contained. Returns the new note's meta plus the blob hashes this
// copy newly wrote, so an Undo (`uncopyNote`) can take exactly those back.
export interface CopyResult {
  meta: ObjectMeta;
  new_blobs: string[];
  replaced: number; // prior copies of the same source this one replaced in the target
}
export const copyNote = (id: string, vault: string, withAssets: boolean) =>
  invoke<CopyResult>('copy_note', { id, vault, with_assets: withAssets });
// Does the target vault already hold a copy of this note? Drives the "will replace" warning.
export const copyStatus = (id: string, vault: string) =>
  invoke<boolean>('copy_status', { id, vault });
export const uncopyNote = (id: string, vault: string, blobs: string[]) =>
  invoke<void>('uncopy_note', { id, vault, blobs });

// Asset bytes for the webview. `kind` picks the derived thumbnail or the full
// blob; the caller wraps the ArrayBuffer in an object URL. Returns null in the
// browser/test mock (no vault), so callers fall back to the missing placeholder.
//
// For the *full* blob prefer `assetUrl` below — this path holds the entire file in
// memory twice (once here, once in the object URL) and cannot seek.
export const resolveAsset = (reference: string, kind: 'full' | 'thumb') =>
  invoke<ArrayBuffer | null>('resolve_asset', { reference, kind });

// Whether this backend can stream a blob from a URL rather than holding it in memory.
//
// True in two different ways, and that is the point: `fm-serve` streams over HTTP, and the
// mobile shell streams over the `fmblob://` URI scheme it registers. The in-memory mock
// (`pnpm dev`, Vitest) has neither and keeps the bytes-and-object-URL path.
//
// **This was silently wrong on the phone.** A Tauri build is `import.meta.env.PROD`, so it
// claimed to stream and then pointed at `/api/blob/…`, a route that only exists in the desktop
// server — every image failed. Same trap as the `invoke` transport switch above, in the same
// file, for the same reason: PROD is not a statement about which backend is present.
//
// So it names the two streaming backends explicitly rather than leaning on `PROD` to imply them,
// and it is a function for the same reason `isPhone` is: as a `const` this read `false` under
// Vitest even in phone mode, so a phone test would have silently exercised the mock's
// object-URL path instead of the `fmblob://` one the device uses.
export function streamsBlobs(): boolean {
  return isPhone() || import.meta.env.PROD;
}

// "A tab is still here" — and nothing else. Not a command: it takes no lock, reads no
// files, and never reaches `fm_app::dispatch`, because the auto-shutdown watchdog is a
// property of this server rather than of the app. Kept separate from `ping` so a hidden
// tab can stay alive without making the server reindex a vault it is not looking at.
// It also carries the **share capability** back, which is why it now has a return value. That
// report has to arrive on a timer — a listener can fail, and a network can stop carrying packets,
// long after the settings screen was last looked at — and this is already the transport's own
// beat. `ping` belongs to the command surface, which knows nothing about sharing.
export async function alive(): Promise<ShareStatus | null> {
  if (!import.meta.env.PROD) return null;
  const r = await fetch('/api/alive', { method: 'POST' }).catch(() => null);
  if (!r?.ok) return null;
  return (await r.json().catch(() => null)) as ShareStatus | null;
}

// ---- Sharing with a nearby device -----------------------------------------------------------
//
// Transport routes, not commands: `dispatch` is shared with `fm-cli` and the phone, and *who is
// calling* is a property of the connection that neither of them has. All of these except `pair`
// are refused unless the request came from the computer itself.

/// Mint a pairing code for the chosen vaults. **A device is paired to audiences, never to the
/// machine**, so this refuses an empty list rather than quietly granting everything.
export const shareCode = (vaults: string[]) =>
  post<{ code: string; expires_in: number }>('/api/share_code', { vaults });

export const setShare = (enabled: boolean) =>
  post<{ enabled: boolean; restart_required: boolean }>('/api/set_share', { enabled });

export const revokeDevices = () => post<{ devices: number }>('/api/revoke_devices', {});

/// Redeem a code. The token comes back as an `HttpOnly` cookie, so nothing here ever sees it —
/// which is the point: a script that could read it could exfiltrate it, and note bodies arrive
/// from collaborators.
export const pairDevice = (code: string, name: string) =>
  post<{ vaults: string[] }>('/api/pair', { code, name });

/// These sit beside `invoke` rather than going through it: they are not commands, so they have no
/// place in the command dispatcher's error handling or its argument conventions.
async function post<T>(path: string, args: unknown): Promise<T> {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error((await r.text()) || r.statusText);
  return (await r.json()) as T;
}

// A URL a media element can point at directly, so the browser fetches only the
// bytes it needs. `<video>` seeking becomes a `Range` request instead of a
// whole-file download, and nothing has to be revoked afterwards.

/** The derivation above, wired to whatever Tauri put on `window`. */
function assetBase(): string {
  const internals = (
    window as unknown as {
      __TAURI_INTERNALS__?: { convertFileSrc?: (path: string, protocol: string) => string };
    }
  ).__TAURI_INTERNALS__;
  return blobBase(internals?.convertFileSrc);
}

/** The URL a blob is served from, with any **anchor fragment kept as a fragment**.
 *
 *  `asset:sha256-…#page=4` points at a place in a PDF, and `#page=N` is the standard PDF open
 *  parameter every real viewer honours. Percent-encoding the whole reference into the path — which
 *  is what this did — buried the `#` where no browser could act on it, so an anchored link opened
 *  the document at page one. The reference is split, the *blob* half encoded, and the fragment put
 *  back where a URL fragment belongs. */
export const assetUrl = (reference: string, kind: 'full' | 'thumb' = 'full') => {
  const hash = reference.indexOf('#');
  const blob = hash === -1 ? reference : reference.slice(0, hash);
  const fragment = hash === -1 ? '' : reference.slice(hash);
  const base = !isPhone() ? '/api/blob/' : assetBase();
  // **The query goes before the fragment**, which is the whole reason this is built by hand rather
  // than concatenated: a `#page=3` has to stay a fragment for the PDF viewer to act on it, and
  // `?kind=thumb#page=3` is the only order a URL parser reads correctly.
  const query = kind === 'thumb' ? '?kind=thumb' : '';
  return `${base}${encodeURIComponent(blob)}${query}${fragment}`;
};

/// Set which attachments this vault pushes with its notes. `max` is a size a person writes
/// ("2MB"), or empty to turn it off. Returns the refreshed vault list, so the caller never has to
/// guess what was actually stored — the backend normalises the size and it comes back formatted.
export const setGitAssetsMax = (vault: string, max: string) =>
  invoke<VaultInfo[]>('set_git_assets_max', { vault, max });
/** **Unused attachments** (2026-11-21, `storage.rs`): files no note uses, apart from those only
 *  their own attachment entry keeps, and what was put aside (held 30 days). */
export interface UnusedFile {
  hash: string;
  size: number;
  kind: 'sound' | 'video' | 'picture' | 'document';
  name: string;
  entries: string[];
}
export interface StorageReport {
  nothing: UnusedFile[];
  attachment_only: UnusedFile[];
  held: { hash: string; size: number; at: number }[];
}
export const storageUnused = (vault: string) => invoke<StorageReport>('storage_unused', { vault });
export const storageRemove = (vault: string, hashes: string[]) =>
  invoke<{ files: number; bytes: number }>('storage_remove', { vault, hashes });
export const storageRestore = (vault: string, hashes: string[]) =>
  invoke<{ files: number }>('storage_restore', { vault, hashes });
/** Whether sound and video travel with this vault's notes, under its size limit. */
export const setGitMedia = (vault: string, sound: boolean, video: boolean) =>
  invoke<VaultInfo[]>('set_git_media', { vault, sound, video });

export const assetStatus = (reference: string) =>
  invoke<AssetStatus>('asset_status', { reference });
export const openExternal = (reference: string) => invoke<void>('open_external', { reference });
/** **Open with…** (2026-11-17): the file in another program — on the phone, the app chosen in
 *  Android's chooser (a content link to the vault's own file, never a copy); elsewhere the
 *  computer's default program for it. */
export async function openWith(reference: string, mime = ''): Promise<void> {
  const share = (globalThis as { __fmShare?: { openWith?(path: string, mime: string): void } })
    .__fmShare;
  if (share?.openWith) {
    const [path] = await invoke<(string | null)[]>('asset_paths', { references: [reference] });
    if (!path) throw new Error('Its file is not on this device.');
    share.openWith(path, mime);
    return;
  }
  return openExternal(reference);
}

// Ingest an uploaded file (drag-drop / picker): stores a content-addressed blob,
// extracts text, creates an asset note, and returns its meta so the editor can
// insert a reference. Raw bytes go in the POST body; the name and vault ride the query.
//
// `vault` is the audience the file joins, and it matters: a PDF dropped onto a lab note
// belongs in the lab vault, beside the notes that reference it and inside the boundary
// its readers already have. Empty means the default vault.
/// The ceiling on a single attachment **on Android only**, where the bytes ride inside a JSON
/// string. Base64 inflates by a third and the payload is copied a few times between the page and
/// Rust, so a large video is not slow here — it fails, or takes the app down with it.
///
/// **It was 48 MB, and that number was arrived at by counting the wrong thing.** The old note
/// reasoned that 48 MB sits "well inside what a WebView will serialise", which is true of the
/// string and false of the operation. Counting the copies a file actually makes on the way in:
/// the `File` itself, the `readAsDataURL` result (~1.37×), Tauri's `JSON.stringify` of the whole
/// message (~1.37×), the JS→Java string marshal (~2.7×, UTF-16), wry's `get_string` and
/// `to_string_lossy` (~1.37× each), `serde_json`'s parse into a `Value` and then into the `data`
/// argument (~1.37× each), and finally the decoded `Vec<u8>`. That is roughly **ten copies**, so a
/// 12 MP photo peaks around 150 MB and the old ceiling permitted a peak near 600 MB — which is not
/// a slow attach, it is `onRenderProcessGone` and the app disappearing with no message
/// (`known-issues.md`: the framework default kills the process and nothing here overrides it).
///
/// **16 MB keeps every photo a phone takes** — a 12 MP JPEG is ~4 MB, a 48 MP one ~12 MB — and
/// drops the peak to roughly a third. Chunking the *encode* would not have helped: it removes one
/// copy of the ten, all the others being on the transport. The real fix is chunked **ingest**
/// (`fm_ingest_chunk`/`fm_ingest_finish` over `BlobStore::put_file`, which already streams and
/// hashes in 64 KB chunks), which bounds the transient regardless of file size and lifts the video
/// refusal. That is a transport change, deliberately not smuggled in beside a bug fix; this number
/// buys the headroom to do it properly. Recorded in `known-issues.md`.
const MAX_INGEST = 16 * 1024 * 1024;

/// How much of a file goes in one chunked message.
///
/// **Well under `MAX_INGEST`, and that is the point.** The ceiling above is where base64 in a
/// JSON argument stops fitting; a slice this size is nowhere near it, so the transient peak stops
/// scaling with the file. 2 MB is ~2.7 MB base64 — small enough that a dozen live copies are
/// still nothing, large enough that a 200 MB video is a hundred messages rather than thousands.
///
/// Kept below `fm_core::chunked::MAX_CHUNK` (4 MB), which refuses anything larger. That limit
/// exists precisely so a frontend cannot reintroduce the problem by calling the whole file
/// "chunk 0".
const CHUNK = 2 * 1024 * 1024;

/// A `Blob` slice as standard base64, without the `data:` prefix.
///
/// Same `FileReader` reasoning as `base64` below: spreading a multi-megabyte array into
/// `String.fromCharCode(...)` throws `RangeError` on exactly the sizes worth sending.
function base64Slice(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error('could not read part of the file'));
    r.onload = () => {
      const t = String(r.result);
      const comma = t.indexOf(',');
      resolve(comma >= 0 ? t.slice(comma + 1) : t);
    };
    r.readAsDataURL(blob);
  });
}

/// An id for one upload. Letters, digits and `-` only — `fm_core::chunked` validates it as a path
/// segment and **refuses** anything else rather than rewriting it, so a generated id must already
/// be in that alphabet.
function uploadId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `u${Date.now().toString(36)}-${rand}`;
}

/// A `File` as standard base64, without the `data:` prefix.
///
/// `FileReader` rather than `btoa(String.fromCharCode(...bytes))`: spreading a multi-megabyte
/// array into a call blows the argument limit and throws `RangeError` on exactly the files worth
/// attaching. The browser does this conversion natively and in one pass.
function base64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error(`could not read ${file.name}`));
    r.onload = () => {
      const s = String(r.result);
      const comma = s.indexOf(',');
      // `data:<mime>;base64,<payload>` — everything after the first comma is the payload.
      resolve(comma >= 0 ? s.slice(comma + 1) : s);
    };
    r.readAsDataURL(file);
  });
}

/** **Dictation** (2026-10-18): a recording in, the words that were said out — by this device's own
 *  speech model, which the assistant runs when Audio transcription is on. Nothing is kept: the
 *  caller puts the words at the caret, and keeps the recording in the note only if this fails.
 *  Rejects with a sentence to show when transcription is off or not running yet. */
export async function dictate(file: File): Promise<string> {
  if (isPhone()) {
    const data = await base64(file);
    return (await shellInvoke<{ text: string }>('fm_dictate', { data })).text;
  }
  if (import.meta.env.PROD) {
    const res = await fetch('/api/dictate', { method: 'POST', body: file });
    if (!res.ok) throw new Error((await res.text()) || res.statusText);
    return ((await res.json()) as { text: string }).text;
  }
  return (await mock.handle<{ text: string }>('dictate', { size: file.size })).text;
}

export async function ingestFile(file: File, vault = ''): Promise<ObjectMeta> {
  // **The same POST the desktop makes, to a different base.** Tauri's raw IPC body does not
  // exist on Android — its own docs: "On Android, InvokeBody::Raw is not supported." Sending a
  // photo as JSON would mean base64, a third larger and copied several times. The shell's
  // `fmblob` protocol handler receives a request body as bytes, so this is an ordinary `fetch`
  // with the File as the body, exactly as the browser path below does.
  if (isPhone()) {
    // **Base64 over the IPC command, because Android has no other door.**
    //
    // This was a `fetch` POST to the `fmblob://` handler, which is correct-looking and silently
    // sends nothing: wry intercepts through `WebViewClient.shouldInterceptRequest`, whose
    // `WebResourceRequest` exposes the URL, method and headers — **and no body**. Android has no
    // accessor for one. So every photo arrived as zero bytes, `ingest` hashed the empty string,
    // and every capture produced the same reference. Tauri's raw IPC body is not available here
    // either (its docs: "On Android, InvokeBody::Raw is not supported"), which leaves JSON, which
    // means base64.
    //
    // The cost is real — about a third more bytes, and a few copies — and it is the price of the
    // media arriving at all.
    // **Over the single-shot ceiling, the file is sliced instead of refused** (2026-09-04).
    //
    // The ceiling was never a judgement about attachment size: it is where base64 in a JSON
    // argument, copied several times between here and Rust, stops fitting on a phone —
    // `outstanding.md` §1.3 called it *"a memory limit wearing a size limit's clothes"*, and it
    // is what refused video. Chunking bounds the transient at one slice whatever the file
    // weighs, and the blob is stored from the assembled file by `BlobStore::put_file`, which
    // already streams and hashes in 64 KB reads.
    //
    // **Small files still take the single-shot path.** One message is cheaper than five, and the
    // path that carries every photo anyone has ever taken with this app should not be rerouted
    // through new code for no gain.
    if (file.size <= MAX_INGEST) {
      const data = await base64(file);
      return shellInvoke<ObjectMeta>('fm_ingest', { name: file.name, vault, data });
    }
    const session = uploadId();
    try {
      let seq = 0;
      for (let at = 0; at < file.size; at += CHUNK) {
        const data = await base64Slice(file.slice(at, Math.min(at + CHUNK, file.size)));
        // Sequential and awaited, deliberately. The backend checks `seq` and refuses a gap, so
        // firing these in parallel would race them into a refusal — and the point of chunking is
        // to hold one slice at a time, which parallel sends undo.
        await shellInvoke<string>('fm_ingest_chunk', { session, seq, vault, data });
        seq += 1;
      }
      return shellInvoke<ObjectMeta>('fm_ingest_finish', { session, name: file.name, vault });
    } catch (e) {
      // **Reclaim the bytes now.** A failed upload on a phone otherwise leaves its slices in
      // app-private storage until the next boot sweep, which on a device someone leaves running
      // is a long time to hold a partial video. Best-effort: the original error is what the user
      // needs to see, so a failed cleanup must not replace it.
      await shellInvoke<void>('fm_ingest_cancel', { session, vault }).catch(() => {});
      throw e;
    }
  }
  if (import.meta.env.PROD) {
    const q = `name=${encodeURIComponent(file.name)}&vault=${encodeURIComponent(vault)}`;
    const res = await fetch(`/api/ingest?${q}`, {
      method: 'POST',
      body: file,
    });
    if (!res.ok) throw new Error((await res.text()) || res.statusText);
    return res.json();
  }
  return mock.handle<ObjectMeta>('ingest', { name: file.name, vault });
}

// Durability, in two tiers. Light: commit the vault's notes to its own git repo
// (returns true if a commit was made) and push them to its remote — text only,
// no media. Heavy: snapshot the whole vault, blobs included, to restic (repo +
// password from the env). `backupStatus` reports what each tier could do right
// now, so the panel promises only what it can deliver.
// Git is per vault — one vault is one repo, one remote, one collaborator list — so
// every command below names the vault it acts on. An empty/absent name means the
// default (the first configured vault), which is what a single-vault install always is.
/** `assetCap` lowers the vault's attachment limit for this commit only — one step of a staged
 *  backup. Absent on every ordinary save. */
export const commit = (message: string, vault = '', assetCap?: number) =>
  invoke<CommitResult>('commit', { message, vault, assetCap });
/** Snapshot one vault's media into *its own* restic repo. Per vault because a restic
 *  repo is per repository — there is no one destination a set of vaults could share.
 *
 *  **Answers what the snapshot held**, which it did not use to: it returned `void`, so the panel
 *  could say a backup had happened and nothing about what was in it. See `BackupRun`. */
export const backup = (vault = '') => invoke<BackupRun>('backup', { vault });
export const backupStatus = () => invoke<BackupStatus>('backup_status');

/** When this vault's media was last snapshotted, and what that snapshot covered.
 *
 *  **Deliberately not part of `backupStatus`.** That one polls every 45 s and already spawns a
 *  process per vault; this spawns another and may be a network round trip, so it is asked when
 *  someone opens the panel rather than on a timer. `unavailable` carries the reason when there is
 *  no answer to be had — which is not the same as `id: null`, meaning the repo opened and has
 *  never been written to. */
export const backupLatest = (vault = '') => invoke<LatestBackup>('backup_latest', { vault });

/** Point one vault's media backup at a restic repository — a path, or an `s3:`/`sftp:` URL.
 *
 *  Per vault, because a restic repo is per repository. An empty `repo` clears it, which is how a
 *  user says "this vault's media stays here" without editing a file. Answers the fresh
 *  `backup_status`, so the panel's promise is the backend's, not one it computed for itself. */
export const setResticRepo = (repo: string, vault = '') =>
  invoke<BackupStatus>('set_restic_repo', { repo, vault });

/** The password that unlocks every restic repository this machine writes to.
 *
 *  **One for all of them** — a per-vault password would multiply the places a secret lives. Kept
 *  `0600` in formicaria's own config directory and never in `vaults.json`, which is a file of paths
 *  a user may reasonably open or send someone. Write-only from here: nothing reads it back, and
 *  `backup_status` reports only whether there is one.
 *
 *  **Lose it and the backups are gone.** Restic has no recovery for a repository whose password is
 *  missing, which is why the panel says so at the moment it is set. */
export const setResticPassword = (password: string) =>
  invoke<BackupStatus>('set_restic_password', { password });

/** Forget the stored password. The repositories are untouched and still need it. */
export const clearResticPassword = () => invoke<BackupStatus>('clear_restic_password');
/** Point the vault at a remote. `name`/`email` are sent only when the vault has no
 *  identity yet — sharing a vault is what makes the committer name matter, so it is
 *  the one moment worth asking. */
export const setGitRemote = (url: string, identity?: { name: string; email: string }, vault = '') =>
  invoke<void>('set_git_remote', { url, vault, ...identity });
/** Who is committing, with no remote involved. `setGitRemote` can also set this, but only
 *  alongside a URL — and git refuses to commit *anything* without a committer, so a user who
 *  never shares still needs it. Asked once on first run; skippable, because notes on disk do
 *  not depend on git having an opinion about who wrote them. */
export const setIdentity = (name: string, email: string, vault = '') =>
  invoke<void>('set_identity', { name, email, vault });
/** Squashes the unpushed commits into one; returns how many were squashed. */
export const push = (message: string, vault = '') => invoke<number>('push', { message, vault });
/** Bring a collaborator's work home. Merges through the `.md` driver, so two people
 *  editing different paragraphs of one note is a non-event; a genuine disagreement
 *  comes back in `conflicts` with the markers in the note's body. */
export const pull = (vault = '') => invoke<PullResult>('pull', { vault });

// Liveness heartbeat. When launched from the desktop icon the server auto-shuts
// down once the tab stops pinging, so closing the tab closes the app. A no-op in
// the dev/test mock backend.
/** Liveness heartbeat, the local poll, and one capability. `changed` is true when the
 *  vault moved on disk under us (a pull, a merge driver, an editor), which the views
 *  cannot see on their own because they are served from the index. `git` says whether this
 *  machine has git at all — **not a dependency, a capability**: the notebook works without
 *  it, only history does not. `restic` is the same kind of claim, and it decides whether
 *  "restore from a backup" is offered at all — Android has no restic and never will, so
 *  there the route is absent rather than present and failing. */
// `since` is the `generation` the last beat handed back — the cursor into "how many times have
// the vaults moved". Hold it and send it every time: `changed` is nothing more than
// `generation > since`, computed server-side.
//
// It is per-client state and it has to be, because `changed` used to be derived from whether
// *this* reindex found drift — and a reindex writes the fresh mtimes back, so the first tab to
// ask consumed the answer and every other client was told "nothing changed" indefinitely. With
// one tab that was a curiosity; with a tab and a tablet it is every edit.
export const ping = (since = 0) =>
  invoke<{
    changed: boolean;
    generation: number;
    git: boolean;
    restic: boolean;
    skipped: SkippedNote[];
    /** Configured vaults that would not open, as `name: why`. A vault that is silently absent is
     *  indistinguishable from data loss, so the heartbeat names it. Almost always empty. */
    unopened_vaults: string[];
    /** The app's clock (2026-10-24), so a change of zone reaches every page within one beat. */
    clock?: ClockAnswer;
  }>('ping', { since });

/** **The app's clock** (2026-10-24, *one app clock*): the zone every view shows and counts days in. */
export const clock = () => invoke<ClockAnswer>('clock');
/** Choose the app's zone — a name (`Asia/Tokyo`), an offset (`+09:00`), or '' for Automatic. */
export const setClock = (zone: string) => invoke<ClockAnswer>('set_clock', { zone });

/** **This device's privacy switches** (`privacy.rs`, 2026-11-17). */
export interface Privacy {
  search: string;
  trackers: boolean;
  ads: boolean;
  cookies: boolean;
  clean_links: boolean;
  gpc: boolean;
  https_always: boolean;
  app_trackers: boolean;
  ddg: boolean;
  more_sites: boolean;
  /** Where lookups go: a key of `resolvers` (Quad9 by default; `network`: unencrypted, as before). */
  dns: string;
  /** The phone: public encrypted-DNS services refused, so apps cannot go around the block. */
  around: boolean;
  sites_off: string[];
  fired: number;
  /** Sites kept signed in when the web's data is forgotten (DuckDuckGo's *Fireproof*). */
  fireproof?: string[];
  /** Forget the web's data and tabs on closing (the computer) or on coming back (the phone). */
  fire_on_close?: boolean;
  v: number;
  engines: { key: string; name: string; url: string }[];
  resolvers: { key: string; name: string; url: string }[];
}
export type PrivacyChange = Partial<
  Pick<
    Privacy,
    | 'search'
    | 'trackers'
    | 'ads'
    | 'cookies'
    | 'clean_links'
    | 'gpc'
    | 'https_always'
    | 'app_trackers'
    | 'ddg'
    | 'more_sites'
    | 'dns'
    | 'around'
    | 'fire_on_close'
  >
> & {
  site_off?: string;
  site_on?: string;
  fire?: boolean;
  fireproof_add?: string;
  fireproof_remove?: string;
};
export const privacy = () => invoke<Privacy>('privacy');
export const setPrivacy = (change: PrivacyChange) => invoke<Privacy>('set_privacy', change);

/** A note the vault could not read, and enough to show it in a list. No path: the backend
 *  resolves that from the same set, so the only files openable this way are ones it just
 *  reported as broken. */
export type SkippedNote = { vault: string; name: string; reason: string };

/** Hand an unreadable note to the OS editor. A desktop convenience only — on the phone there
 *  is no OS editor, so the in-app raw editor (`readSkipped`/`resolveSkipped`) is the real path.
 *  Fails closed if the note has since been fixed, which is what makes a stale panel harmless. */
export const openSkipped = (vault: string, name: string) =>
  invoke<void>('open_skipped', { vault, name });

/** The **raw text** of an unreadable note, for the in-app editor — markers and all. Same
 *  allowlist as `openSkipped`: the path is resolved from the backend's current skipped set,
 *  never the caller. This is what lets a conflict be fixed in-app, including on the phone. */
export const readSkipped = (vault: string, name: string) =>
  invoke<{ text: string }>('read_skipped', { vault, name });

/** Write the user's resolved raw text back over an unreadable note (byte-for-byte, no
 *  side-picking). Returns whether it now parses, so the editor can tell "resolved" from
 *  "still has conflict markers". The note re-enters every view on the next poll. */
export const resolveSkipped = (vault: string, name: string, text: string) =>
  invoke<{ parses: boolean }>('resolve_skipped', { vault, name, text });

/** The audiences that exist. `[]` is the first-run signal — the one answer that means
 *  "nothing else in this app can work yet". */
export const listVaults = () => invoke<VaultInfo[]>('list_vaults');
/** What creating a vault here would do. Called per keystroke; the server owns the verdict. */
export const checkPath = (name: string, path: string) =>
  invoke<PathCheck>('check_path', { name, path });
/** Create, register and open a vault — live, with no restart. Returns the new list. */
export const createVault = (name: string, path: string) =>
  invoke<VaultInfo[]>('create_vault', { name, path });

/** What importing this folder would involve, and whether it can be. Called per keystroke like
 *  `checkPath`, and it answers for the destination too — so the panel never has to combine two
 *  verdicts of its own. `vault` names an existing vault; empty means the new one in `name`/`path`. */
export const checkImport = (source: string, vault = '', name = '', path = '') =>
  invoke<ImportCheck>('check_import', { source, vault, name, path });

/** Convert a Logseq graph or an Obsidian vault into notes. Host-only (it reads a folder on this
 *  machine), and a single blocking call — the preview above is what makes that acceptable, since
 *  it states the size before the button is pressed. */
export const runImport = (
  source: string,
  vault: string,
  name: string,
  path: string,
  stubs: boolean,
  rules: ImportRules = {},
) => invoke<ImportReport>('run_import', { source, vault, name, path, stubs, ...rules });

/** What a folder of watch files (`.fit`, or one file) would add to a vault's training log — new
 *  activities and sets, files imported before, damaged files, possible duplicates. Reads the
 *  folder; writes nothing. Host-only, like `checkImport`. */
export const fitPreview = (path: string, vault = '') =>
  invoke<FitReport>('fit_preview', { path, vault });

/** Read a folder of watch files into a vault's training log, as one commit. A second run adds
 *  nothing. Host-only; the folder is only read. */
export const importFit = (path: string, vault = '') =>
  invoke<FitReport>('import_fit', { path, vault });

/** **Watch files the phone was handed** — shared to formicaria, or found in the folder the person
 *  granted (`decisions.md` 2026-11-20, *The phone takes watch files*): each file goes up as a
 *  chunked upload (the same slices `ingestFile` sends), then one `import_fit_files` reads them all
 *  into the training log as one commit — the same notes as `importFit`, and no attachment note. */
export async function importFitFiles(files: File[], vault = ''): Promise<FitReport> {
  if (!isPhone() && !import.meta.env.PROD) {
    return invoke<FitReport>('import_fit_files', {
      files: files.map((f) => ({ session: '', name: f.name })),
      vault,
    });
  }
  const sent: { session: string; name: string }[] = [];
  for (const file of files) {
    const session = uploadId();
    let seq = 0;
    for (let at = 0; at < file.size || seq === 0; at += CHUNK) {
      const slice = file.slice(at, Math.min(at + CHUNK, file.size));
      if (isPhone()) {
        const data = await base64Slice(slice);
        await shellInvoke<string>('fm_ingest_chunk', { session, seq, vault, data });
      } else {
        const q = `session=${session}&seq=${seq}&vault=${encodeURIComponent(vault)}`;
        const res = await fetch(`/api/ingest_chunk?${q}`, { method: 'POST', body: slice });
        if (!res.ok) throw new Error((await res.text()) || res.statusText);
      }
      seq += 1;
    }
    sent.push({ session, name: file.name });
  }
  return invoke<FitReport>('import_fit_files', { files: sent, vault });
}

/** **A planned session as a workout file for a watch** (`decisions.md` 2026-11-20, the Coach's item
 *  6): its name and bytes (base64), how many steps, whether they are all open (no numbers yet), and
 *  sentences about what was not sent. Writes nothing. */
export const workoutFit = (id: string) => invoke<WorkoutFile>('workout_fit', { id });

/** Clone a collaborator's vault and register it. The identity is **required**, not a
 *  courtesy: a shared vault is exactly where committing as the placeholder would attribute
 *  everyone's work to one fake person. Validated before anything is fetched, so a typo
 *  refuses while the disk is still untouched. */
export const cloneVault = (
  name: string,
  path: string,
  url: string,
  gitName: string,
  gitEmail: string,
) => invoke<VaultInfo[]>('clone_vault', { name, path, url, gitName, gitEmail });

/** Can we reach this repo, and if not, why not — asked before a clone commits to a folder.
 *  Never throws: every outcome is a state the form renders, because this runs while the user
 *  is still typing and an error banner per keystroke would be worse than useless. */
export const probeRemote = (url: string) => invoke<RemoteProbe>('probe_remote', { url });

/** Where this machine keeps git credentials, and whether it has one for this URL. */
export const gitAuth = (url = '') => invoke<GitAuth>('git_auth', { url });

/** Give this machine a credential for a private repo.
 *
 *  **Where it lands depends on the platform, and that is deliberate.** With git installed it
 *  goes to git's own credential helper — the platform keychain — and formicaria stores nothing,
 *  so the terminal and every other tool get it too. On a phone there is no helper, so the app
 *  keeps it in its own private storage.
 *
 *  The token is write-only from the UI's side: nothing ever reads it back. */
export const setGitCredential = (url: string, token: string, username = '') =>
  invoke<GitAuth>('set_git_credential', { url, token, username });

/** Forget the token this device holds. Only meaningful where storage is `app`. */
export const clearGitCredential = (url = '') => invoke<GitAuth>('clear_git_credential', { url });

/** Restore a vault from a restic backup and register it — the third way a vault comes into
 *  being, and the one for a machine that is not the machine the vault was on.
 *
 *  **What comes back is notes and media, with no history.** `backup` snapshots the vault's
 *  own directories and deliberately not its root, so `.git` was never in the repo — no
 *  remote, no collaborators, no identity. It is a *recovery*, not a *join*.
 *
 *  No password argument, and there will not be one: it is read from `RESTIC_PASSWORD` on the
 *  server. The app holds no secret of its own and a restore is not the place to start. */
export const restoreVault = (name: string, path: string, repo: string) =>
  invoke<VaultInfo[]>('restore_vault', { name, path, repo });

/** Whether this copy can update itself, what it is, and whether there is a version to go back to.
 *  A *launcher* concern served by fm-serve, not a vault command — the same shape as `agentStatus`,
 *  and for the same reason: an updater is a property of this downloaded folder, not of a vault.
 *
 *  `can_check` and `can_install` are deliberately separate. A copy under `C:\Program Files`, or one
 *  whose launcher predates the rescue preamble, can still be *told* a fix exists — it just cannot
 *  install it — and collapsing the two would throw that half away.
 *
 *  `previous` is the version sitting in the folder ready to be restored, read from disk rather than
 *  remembered, so it stays true across a restart. Null when there is nothing to go back to. */
export const updateStatus = () => invoke<UpdateStatus>('update_status');

/** **formicaria's own browser** (`decisions.md` 2026-11-15): Firefox ESR downloaded from Mozilla
 *  into formicaria's settings folder, with formicaria's add-on, which keeps the page you are on as a
 *  note. Transport routes of the desktop server, like the updater's; a computer only. */
export const browserStatus = () => invoke<BrowserStatus>('browser_status');
export const browserSetup = () => invoke<BrowserStatus>('browser_setup');
export const browserSet = (p: { open_in_it?: boolean; block_ads?: boolean; web_push?: boolean }) =>
  invoke<BrowserStatus>('browser_set', p);
export const browserOpen = () => invoke<BrowserStatus>('browser_open');

/** Load the page again, from the program that is running now. After an update the tab still holds
 *  the previous version's interface; this is how it becomes the new one. A function of its own so a
 *  test can watch it being called. */
export function reloadPage(): void {
  window.location.reload();
}

/** How far getting a newer version has got. Held in memory on the server only. `total` is null when
 *  the server sends no length, and the panel then says bytes rather than inventing a percentage. */
export type UpdateProgress = {
  stage: 'manifest' | 'download' | 'unpack' | 'ready' | 'failed';
  done: number;
  total: number | null;
  error: string | null;
};

/** Everything the update rows need, in one answer — the same shape on the desktop and the phone,
 *  because the same panel renders both. */
export type UpdateStatus = {
  can_check: boolean;
  can_install: boolean;
  why: string;
  current: string | null;
  available: string | null;
  previous: string | null;
  can_go_back: boolean;
  checking: boolean;
  check: boolean;
  last_check: number;
  error: string | null;
  progress?: UpdateProgress | null;
  page?: string;
  /** The app store that keeps this copy up to date, by name (a phone installed from F-Droid, say),
   *  or null. Its own check then starts off; the person can still turn it on. */
  updated_by?: string | null;
};

/** Look now, rather than waiting for the once-a-day check. An explicit ask ignores the switch and the
 *  interval — somebody pressed the button — and clears an earlier "no" to a version they went back
 *  from. */
export const updateCheckNow = () => invoke<UpdateStatus>('update_check');

/** The switch. Off means formicaria never asks on its own; *Check now* still works. */
export const setUpdateCheck = (check: boolean) =>
  invoke<UpdateStatus>('set_update_check', { check });

/** Start getting the newest version. Answers at once and works in the background; poll
 *  `updateStatus` for `progress`. */
export const updateStart = () => invoke<UpdateStatus>('update_start');

/** Stop getting it. What already arrived is kept, so starting again resumes. */
export const updateCancel = () => invoke<UpdateStatus>('update_cancel');

/** Desktop: install what was got and restart into it. Answers before it stops. */
export const updateApply = () => invoke<{ restarting: boolean }>('update_apply');

/** **Android: open the newest APK in the browser.** A phone cannot restart into a new version —
 *  only Android's installer can replace an app — and since 2026-10-31 the app no longer installs
 *  anything itself (`decisions.md#track-m`, *a phone update opens in the browser*): the shell's
 *  activity opens one fixed address, the newest release's APK, and the person taps **Open** when
 *  the browser has it. The method takes **no argument**, so nothing on the page can name another.
 *
 *  Returns `'ok'` once the browser was asked, or the reason it could not. `null` when this is not
 *  the Android app, which is also how the panel knows which words to use. */
export function downloadOnPhone(): string | null {
  const bridge = (globalThis as { __fmUpdate?: { download(): string } }).__fmUpdate;
  return bridge ? bridge.download() : null;
}

/** Whether this is the Android app, whose Update opens the browser. */
export function phoneUpdatesInBrowser(): boolean {
  return (
    typeof (globalThis as { __fmUpdate?: { download?: unknown } }).__fmUpdate?.download ===
    'function'
  );
}

/** Put the previous version back and restart into it. Answers before it stops, so the tab is told
 *  to expect the gap rather than discovering it. Host-bound: a paired device does not decide what
 *  program this machine runs. */
export const updateRollback = () => invoke<{ restarting: boolean }>('update_rollback');

/** What this installation is configured as. Cheap — no shelling out — so Settings can be
 *  opened freely, unlike `backupStatus` which runs `git ls-remote` per vault. */
export const config = () => invoke<Config>('config');

/** Create a paper note from whatever the user pasted — a BibTeX entry, a DOI, an arXiv id or
 *  link, or a bare title. **Offline**: the core links no HTTP client (the owner's ruling in
 *  `fm-agent-run`'s Cargo.toml), so an identifier is *recognised*, never resolved. */
export const createPaper = (input: string, vault = '') =>
  invoke<ObjectMeta>('create_paper', { input, vault });
/** This note's citation as a BibTeX entry. Server-side so the format has one implementation. */
export const paperBibtex = (id: string) => invoke<string>('paper_bibtex', { id });
/** The user's saved `.view` files, aggregated across vaults. A broken one carries `error`. */
/** Save the arrangement you are looking at as a named view, in the vault's `views/` folder.
 *  Still not a filter editor — the grammar is nine predicates and a UI for it is a query builder —
 *  but one `tag` may narrow it, because "the ones tagged `paper`" is a sentence a person says and
 *  without it the app can offer no filtered view at all. A view whose filter is richer than a
 *  single tag is refused rather than silently flattened. */
export const saveView = (
  name: string,
  view: 'board' | 'agenda' | 'timeline',
  group_by = '',
  vault = '',
  tag = '',
) => invoke<ViewInfo[]>('save_view', { name, view, group_by, vault, tag });
/** Rename a saved view. **Its own command on purpose** — saving under a new name and deleting the
 *  old one slips past the refuse-don't-flatten guard and would silently drop a hand-written filter. */
export const renameView = (from: string, to: string, vault = '') =>
  invoke<ViewInfo[]>('rename_view', { from, to, vault });
/** Remove a saved view. Missing is success — the user asked for it to be gone. */
export const deleteView = (name: string, vault = '') =>
  invoke<ViewInfo[]>('delete_view', { name, vault });
export const listViews = () => invoke<ViewInfo[]>('list_views');

/** Every theme across every vault. Each carries the vault that holds it, which the write commands
 *  below need — a name alone resolves against the default vault and finds nothing. */
export const listThemes = () => invoke<ThemeInfo[]>('list_themes');
/** The CSS of one theme, for the editor and for applying it. */
export const readTheme = (name: string, vault = '') =>
  invoke<string>('read_theme', { name, vault });
/** Write a theme and get the new list back. Refused above 128 KB, before anything is written. */
export const saveTheme = (name: string, css: string, vault = '') =>
  invoke<ThemeInfo[]>('save_theme', { name, css, vault });
/** Rename a theme. Moves the bytes; never rewrites them. */
export const renameTheme = (from: string, to: string, vault = '') =>
  invoke<ThemeInfo[]>('rename_theme', { from, to, vault });
/** Remove a theme. Missing is success — the user asked for it to be gone. */
export const deleteTheme = (name: string, vault = '') =>
  invoke<ThemeInfo[]>('delete_theme', { name, vault });
/** Run one saved view by name — the query is defined server-side; we send only the name. */
export const runView = (name: string) => invoke<ViewResult>('run_view', { name });

// ── Trackers (`decisions.md#data`, 2026-10-11) ───────────────────────────────────────────────────
// `crates/fm-app/src/log.rs`, and `packs.rs` for the food list the last few read.

/** A view's days: each one's sums, how complete they are, its targets, and (asked for) its entries.
 *  The view is named, never described — no query crosses the wire. */
export const logDays = (view: string, from: string, to: string, rows = false) =>
  invoke<LogDays>('log_days', { view, from, to, rows });
/** What the person tracks in the Health diary (`health_trackers`). */
export const healthTrackers = () => invoke<Tracker[]>('health_trackers', {});
/** The health record: every note with a `record` kind (`health_record`). */
export const healthRecord = () => invoke<HealthRecord>('health_record', {});
/** The Health cards, and the followed ones counted on `day` (`health_guidance`). */
export const healthGuidance = (day: string) => invoke<HealthGuidance>('health_guidance', { day });
/** The Health diary over a span, with its counts (`health_days`). */
export const healthDays = (from: string, to: string, weeks = false) =>
  invoke<HealthDays>('health_days', { from, to, weeks });
/** What was logged before, most used in this slot first. */
export const logRecent = (view: string, opts: { slot?: string; q?: string; limit?: number } = {}) =>
  invoke<RecentItem[]>('log_recent', { view, ...opts });
/** **Every song**, as its note (`log: music`), sorted by title — asked once by the Songs screen,
 *  which filters and sorts in memory while the person types (`decisions.md#ui`, 2026-11-13). */
export const musicLibrary = () => invoke<ObjectMeta[]>('music_library');
/** A playlist: a note tagged `playlist`, its songs' note ids in the body's order. */
export interface Playlist {
  id: string;
  title: string;
  songs: string[];
}
/** Every playlist, by title. */
export const musicPlaylists = () => invoke<Playlist[]>('music_playlists');
/** **Audio in notes** (2026-11-21): a note's embedded sound files, each with the song that has the
 *  same file, if one does (`music::AudioNote`). */
export interface NoteTrack {
  reference: string;
  title: string;
  song: string | null;
}
export interface AudioNote {
  id: string;
  title: string;
  vault: string;
  tracks: NoteTrack[];
}
export const musicNotes = () => invoke<AudioNote[]>('music_notes');
/** A note's audio as songs (made once, the same file): their ids, in the note's order. */
export const songsFromNote = (note: string) => invoke<string[]>('songs_from_note', { note });
/** **Every video** (`log: video`, 2026-11-17) and the collections that link them. */
export const videoLibrary = () => invoke<ObjectMeta[]>('video_library');
export const videoCollections = () => invoke<Playlist[]>('video_collections');

/** **Save media** (`decisions.md` 2026-11-17): what an address holds, before anything is fetched. */
export interface MediaProbe {
  title: string | null;
  uploader: string | null;
  duration: number | null;
  thumbnail?: string | null;
  site?: string | null;
  live: boolean;
  video: boolean;
  audio: boolean;
  heights: number[];
}
export interface MediaAsk {
  url: string;
  page: string;
  what: 'video' | 'audio' | 'mp3';
  quality?: number;
  mp3?: string;
  into: 'music' | 'videos' | 'note';
  /** A playlist or collection's note id, or `new:<name>`. */
  list?: string;
  note?: string;
  vault?: string;
  /** What the page said the media is, for a file whose address says nothing (a Bandcamp track's
   *  stream): its title, artist, album and own page (`fm_app::media::Meta`). */
  meta?: MediaMeta;
}
export interface MediaMeta {
  title?: string;
  artist?: string;
  album?: string;
  source?: string;
}
export interface MediaJob {
  id: number;
  url: string;
  title: string;
  what: 'video' | 'audio' | 'mp3';
  state: 'tools' | 'downloading' | 'converting' | 'filing' | 'done' | 'failed' | 'cancelled';
  progress: number | null;
  error: string | null;
  note: string | null;
}
export interface MediaTools {
  ytdlp: boolean;
  ffmpeg: boolean;
  ytdlp_version: string;
  ffmpeg_version: string;
  supported: boolean;
}
export const mediaTools = () => invoke<MediaTools>('media_tools');
/** **Your music in other players** (Subsonic, `subsonic.rs`): this computer's switch and password. */
export interface Subsonic {
  on: boolean;
  user: string;
  password: string;
  shared: boolean;
}
export const subsonic = () => invoke<Subsonic>('subsonic');
export const subsonicSet = (c: { on?: boolean; renew?: boolean }) =>
  invoke<Subsonic>('subsonic_set', c);
export const mediaProbe = (url: string) => invoke<MediaProbe>('media_probe', { url });
export const mediaSave = (ask: MediaAsk) => invoke<{ id: number }>('media_save', { ...ask });
export const mediaJobs = () => invoke<MediaJob[]>('media_jobs');
export const mediaCancel = (id: number) => invoke<null>('media_cancel', { id });
/** The phone's halves (its shell runs yt-dlp): the arguments for a choice, what `-J` said summed
 *  up, a failure as a person reads it, and filing the finished file. */
/** The files of a queue on this phone, for its native player (`asset_paths`): null where absent. */
export const assetPaths = (references: string[]) =>
  invoke<(string | null)[]>('asset_paths', { references });
export const mediaArgs = (ask: MediaAsk, dir: string) =>
  invoke<{ runs: string[][]; join: boolean }>('media_args', { ask: { ...ask }, dir });
export const mediaProbeRead = (json: string) => invoke<MediaProbe>('media_probe_read', { json });
export const mediaExplain = (stderr: string) => invoke<string>('media_explain', { stderr });
export const mediaKeep = (ask: MediaAsk, file: string, info: unknown, session: string) =>
  invoke<{ note: string }>('media_keep', { ask: { ...ask }, file, info, session });
/** The recipes saved in a log, each with the sum of its ingredients. */
export const logRecipes = (view: string) => invoke<Recipe[]>('log_recipes', { view });
/** One day's nutrients; `planned` counts what is planned too (a day still to come). */
export const logNutrients = (view: string, day: string, planned = false) =>
  invoke<Nutrients>('log_nutrients', { view, day, planned });
/** One request to Open Food Facts, made by the shell. `null` when they have no such product. */
export const productLookup = (code: string) =>
  invoke<ProductFound | null>('product_lookup', { code });
/** Whether a label can be read on this device, and by which model; `why` says what is missing.
 *  Asked before a picture is taken. */
export const labelReader = () =>
  invoke<{ ready: boolean; model: string; why: string }>('label_reader', {});
/** A photograph of a packet's label, read by the assistant on this device: its text, and which
 *  model read it. The picture (a JPEG, base64) is kept nowhere and nothing is written. */
export const readLabelPhoto = (data: string) =>
  invoke<{ text: string; model: string }>('read_label', { data });
/** A recipe read from a page the person chose, to be kept as their own (2026-10-18). */
export const recipeFromLink = (link: string) => invoke<WebRecipe>('recipe_from_link', { link });
/** The carried recipes, by collection; only the NHLBI's is carried today. */
export const recipeLibrary = (book = '') => invoke<RecipeLibrary>('recipe_library', { book });
/** Help → *Put the tutorials back*: the missing tutorials, written again into this notebook. */
export const putBackTutorials = (vault = '') =>
  invoke<ObjectMeta[]>('put_back_tutorials', { vault });
/** Every collection carried in the app, each naming itself (2026-10-18). */
export const recipeLibraries = () => invoke<RecipeLibrary[]>('recipe_libraries', {});
/** Hand the computer's program the reminders it says itself when no page is open. */
export const remindSet = (items: { title: string; text: string; at: number }[]) =>
  invoke<void>('remind_set', { items });
export const reminders = (from: string, days = 14) =>
  invoke<Reminder[]>('reminders', { from, days });
export const exerciseLibrary = () => invoke<ExerciseLibrary>('exercise_library', {});
export const logKitchen = () => invoke<{ id: string; title: string }[]>('log_kitchen', {});
export const logProducts = () => invoke<Product[]>('log_products', {});
export const logRoutines = (view: string) => invoke<Routine[]>('log_routines', { view });

/** What can be followed in a group (`food` or `fitness`): the library carried in the app. */
export const planLibrary = (group: string) => invoke<PlanLibrary>('plan_library', { group });
/** The person's own measurements, from the note that holds them. Empty when there is none. */
export const planProfile = () => invoke<PlanProfile>('plan_profile');
/** A library option with its numbers worked out for this person. */
export const planPreview = (id: string, day: string) =>
  invoke<PlanPreview>('plan_preview', { id, day });
/** The week holding `day`, measured against the plan in force. */
/** `planned` counts what is planned too: what a day on the menu would come to. */
export const planProgress = (group: string, day: string, planned = false) =>
  invoke<PlanProgress>('plan_progress', { group, day, planned });
/** The "worth watching" set of a group for the week holding `day`, with its four-week trend. */
export const planWatch = (group: string, day: string) =>
  invoke<PlanWatch>('plan_watch', { group, day });
/** Fitness → Coach (`coach.rs`): the Coach plan in force on `day` and its own calendar from `from`
 *  to `to` — training, the Menu's planned meals and meetings, by day. Writes nothing. */
export const coach = (day: string, from: string, to: string) =>
  invoke<CoachAnswer>('coach', { day, from, to });
/** Each of `weeks` weeks up to the one holding `day`: planned and done, per sport. Writes nothing. */
export const coachProgress = (day: string, weeks = 8) =>
  invoke<CoachWeekProgress[]>('coach_progress', { day, weeks });
/** Imported watch sessions and the planned ones they may be (on `day`, or all). Writes nothing. */
export const matchPlanned = (day = '') => invoke<CoachMatches>('match_planned', { day });
/** The person said yes: fold an imported session into the planned one it was, as one step. */
export const acceptMatch = (planned: string, imported: string) =>
  invoke<CoachFolded>('accept_match', { planned, imported });
/** Create several notes in one write. */
export const createNotes = (notes: NoteDraft[], vault = '') =>
  invoke<ObjectMeta[]>('create_notes', { notes, vault });
/** Set several properties in one write (an empty string removes one). Answers what each was. */
export const setProperties = (id: string, props: Record<string, string | number>) =>
  invoke<{ previous: Record<string, string | null> }>('set_properties', { id, props });
export const foodSearch = (q: string, limit = 20) => invoke<FoodHit[]>('food_search', { q, limit });
export const foodGet = (id: string) => invoke<FoodDetail | null>('food_get', { id });
/** The food list this app carries. Reading it changes nothing. */
export const packStatus = () => invoke<PackStatus>('pack_status');

/** One of your own calendars, as this machine reads it. **The address is never sent back** — it is a
 *  secret (anyone holding it reads the whole calendar), so the server returns only its `host`.
 *  `last` is the outcome of the most recent read: the counts, or an `error`. */
export type CalendarFeed = {
  label: string;
  host: string;
  vault: string;
  /** The calendar's own zone, as its feed declares it (`X-WR-TIMEZONE`). */
  zone?: string | null;
  last: {
    at: number;
    error?: string;
    created?: number;
    moved?: number;
    cancelled?: number;
    unchanged?: number;
    past?: number;
    undated?: number;
    noId?: number;
    repeating?: number;
    series?: number;
  } | null;
};

export type Calendars = {
  /** Your zone as saved: a name (`Asia/Tokyo`) or an offset (`+09:00`). */
  offset: string;
  /** The zone in force — the clock every meeting is written on (`decisions.md` 2026-10-23). */
  zone: string;
  /** This computer's own zone, when it can be read. */
  system: string | null;
  lastChecked: number;
  pulling: boolean;
  feeds: CalendarFeed[];
};

/** Your calendars and how each last read went. Desktop only: the addresses live on this computer. */
export const calendars = () => invoke<Calendars>('calendars');
/** Add a calendar by its private address (Google: *Settings → Integrate calendar → Secret address in
 *  iCal format*). Write-only from here: nothing ever reads the address back. */
export const calendarAdd = (label: string, url: string, vault: string) =>
  invoke<Calendars>('calendar_add', { label, url, vault });
export const calendarRemove = (label: string) => invoke<Calendars>('calendar_remove', { label });
/** Read every calendar now rather than at the next hourly check. */
export const calendarReadNow = () => invoke<Calendars>('calendar_pull');

/** Gmail, read-only, as this computer reads it. Never carries the token or the client secret. */
export type MailStatus = {
  configured: boolean;
  connected: boolean;
  email: string;
  label: string;
  since: string;
  vault: string;
  read: number;
  lastChecked: number;
  reading: boolean;
  last: {
    at: number;
    error?: string;
    messages?: number;
    waiting?: number;
    newConversations?: number;
    updatedConversations?: number;
    invites?: { created: number; moved: number; cancelled: number };
  } | null;
  /** What the assistant made of each conversation it read, newest first: `latest` is the email it
   *  read up to, `said` its verdict in words ("nothing to change — …" included). */
  heard?: { note: string; title: string; latest: string; said: string; at: number }[];
};

export const mailStatus = () => invoke<MailStatus>('mail_status');
/** Save the Google Cloud client, and which mail to read: a label, since a date, into a notebook.
 *  An empty id or secret keeps the one already saved. */
export const mailSetup = (s: {
  clientId: string;
  clientSecret: string;
  label: string;
  since: string;
  vault: string;
}) => invoke<MailStatus>('mail_setup', s);
/** Start the Google sign-in: answers the address of Google's consent page. */
export const mailConnect = (origin: string) => invoke<{ url: string }>('mail_connect', { origin });
export const mailReadNow = () => invoke<MailStatus>('mail_read_now');
export const mailDisconnect = () => invoke<MailStatus>('mail_disconnect');

/** **The usage diary** (`fm_app::diary`, 2026-11-20): this device's, kept on it. */
export interface DiaryStatus {
  on: boolean;
  bytes?: number;
  days?: number;
  since?: string | null;
  keep_days?: number;
}
export const diaryStatus = () => invoke<DiaryStatus>('diary_status');
export const diarySet = (on: boolean) => invoke<DiaryStatus>('diary_set', { on });
export const diaryForget = () => invoke<DiaryStatus>('diary_forget');
export const diaryNote = (events: unknown[]) => invoke<unknown>('diary_note', { events });
