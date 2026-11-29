// Browser-only fallback: a tiny in-memory store that answers the same commands
// the Rust backend does, so the board is developable with `pnpm dev` and no
// desktop shell. It mirrors the backend's grouping (newest-first, first-seen
// column order) so what you see in the browser matches the real window. This
// file is deliberately NOT under src/renderers — status names live here, never
// in a renderer, which is the invariant the CI grep enforces.
import sectionsJson from './sections.json';
import { parseStamp } from './stamp';
import { GIT_ASSETS_CEILING, humanSize } from './size';
import { isPhone } from './platform';
import { proposalState, closedAt } from './proposalState';
import { deviceZone } from './zoneLabel';
import type {
  AssetStatus,
  BackupStatus,
  LatestBackup,
  BackupRun,
  Board,
  Column,
  Config,
  NoteDetail,
  ObjectMeta,
  FitReport,
  WorkoutFile,
  ImportCheck,
  ImportReport,
  PathCheck,
  PullResult,
  VaultInfo,
  ThemeInfo,
  ViewInfo,
  ViewResult,
  ConflictInfo,
  DuplicateFamily,
  Unrecorded,
  NoteDraft,
  Highlight,
} from './types';
import * as tracker from './mockTracker';
import * as plan from './mockPlan';
import * as coachMock from './mockCoach';
import { healthGuidance } from './health/mockGuidance';

/** The mock's stand-in for Rust's `Stamp::from_str`: empty clears, a valid stamp
 *  is stored verbatim (the canonical form is what the server would write back),
 *  and garbage throws the way `apply_property` returns an error. */
function parseStampOrThrow(key: string, value: string): string | null {
  if (!value) return null;
  const s = parseStamp(value);
  if (!s) throw new Error(`${key} must be YYYY-MM-DD or YYYY-MM-DDTHH:MM: ${value}`);
  return s.time ? `${s.day}T${s.time}` : s.day;
}

let seq = 0;
function makeNote(partial: Partial<ObjectMeta> & { preview: string }): ObjectMeta {
  const stamp = new Date(Date.now() - seq * 60000).toISOString();
  // `M0CK`, not `MOCK`: a ULID is Crockford base32, which excludes I, L, O and U. The old
  // prefix meant no mock id ever parsed as a ULID, so anything that checks id *shape* — the
  // discussion-message test, for one — behaved differently here than against the server.
  // Still readable as "mock", now actually well-formed.
  const id = 'M0CK' + String(seq).padStart(22, '0');
  seq += 1;
  return {
    id,
    type: 'note',
    title: null,
    status: null,
    due: null,
    start: null,
    hard: false,
    created: stamp,
    updated: stamp,
    tags: [],
    assets: [],
    props: {},
    // Derived from location in the real backend; here, just a label to badge with.
    vault: 'personal',
    ...partial,
  };
}

// Proposals accepted this session — with no git, "the branch was merged and deleted" is modelled as
// membership here, which flips `proposal_diff` to the merged/gone answer.
const acceptedProposals = new Set<string>();
/** The mock's app clock: '' is Automatic, this browser's zone (2026-10-24). */
let mockClockZone = '';
const freshPrivacy = () => ({
  search: 'duckduckgo',
  trackers: true,
  ads: true,
  cookies: true,
  clean_links: true,
  gpc: true,
  https_always: false,
  app_trackers: false,
  ddg: false,
  more_sites: false,
  dns: 'quad9',
  around: false,
  sites_off: [] as string[],
  fired: 0,
  fireproof: [] as string[],
  fire_on_close: false,
  v: 0,
  engines: [
    { key: 'duckduckgo', name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
    { key: 'startpage', name: 'Startpage', url: 'https://www.startpage.com/do/search?q=%s' },
    { key: 'brave', name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
    { key: 'mojeek', name: 'Mojeek', url: 'https://www.mojeek.com/search?q=%s' },
    { key: 'kagi', name: 'Kagi', url: 'https://kagi.com/search?q=%s' },
  ],
  resolvers: [
    { key: 'quad9', name: 'Quad9', url: 'https://dns.quad9.net/dns-query' },
    { key: 'mullvad', name: 'Mullvad DNS', url: 'https://dns.mullvad.net/dns-query' },
    {
      key: 'mullvad-adblock',
      name: 'Mullvad DNS, refusing ads and trackers',
      url: 'https://adblock.dns.mullvad.net/dns-query',
    },
    { key: 'network', name: "The network's own (not encrypted)", url: '' },
  ],
});
let mockPrivacy = freshPrivacy();
let mockMediaJobs: import('./ipc').MediaJob[] = [];
/** Files the stand-in treats as sound (the server reads a file's first bytes; the mock is told). */
/// A note's versions, for ⋯ → History in tests. `reset()` clears it.
const mockHistory = new Map<
  string,
  { commit: string; author: string; time: string; body: string }[]
>();
export function setHistory(
  id: string,
  versions: { commit: string; author: string; time: string; body: string }[],
): void {
  mockHistory.set(id, versions);
}
/// The shipped sections' rules, for the mock: the same markers `sections.rs` reads.
function mockInSection(key: string, n: ObjectMeta): boolean {
  const p = n.props ?? {};
  const has = (k: string) => p[k] !== undefined && p[k] !== null && p[k] !== '';
  switch (key) {
    case 'notes':
      return n.type !== 'asset' && !has('log') && !has('thread_of') && !has('proposes');
    case 'web':
      return n.kind_key === 'web';
    // A status, or a due date and no start; never a plan (`tasks.kind`, 2026-11-23).
    case 'tasks':
      return !has('program') && (!!n.status || (!!n.due && !n.start));
    case 'agenda':
      return !!n.start || !!n.due;
    case 'food':
      return p.log === 'food' || has('recipe');
    case 'fitness':
      return p.log === 'workout';
    case 'health':
      return p.log === 'health';
    case 'music':
      return p.log === 'music';
    case 'videos':
      return p.log === 'video';
    case 'discussions':
      return has('thread_of');
    case 'collaboration':
      return has('proposes');
    default:
      return false;
  }
}

export const mockSoundRefs = new Set<string>();
/** The stand-in's blobs per vault, as `storage.rs` would find them on disk (tests fill it). */
export const mockBlobs: Record<string, { hash: string; size: number; kind: string }[]> = {};
const mockHeld: Record<string, { hash: string; size: number; kind: string; at: number }[]> = {};
/** Every save asked of the stand-in, as asked (the tests read what each carried). */
export const mockMediaAsks: Record<string, unknown>[] = [];
let mockSubsonic = { on: false, user: 'formicaria', password: '', shared: false };
function mockClock() {
  const zone = mockClockZone || deviceZone();
  return {
    v: 1,
    zone,
    source: mockClockZone ? 'chosen' : 'automatic',
    chosen: mockClockZone,
    system: deviceZone(),
    now: new Date().toISOString(),
    instants: true,
  };
}

/// A day in the **current** month, `offset` days from today, clamped to the month's bounds.
///
/// **The fixtures used to carry literal dates** (`due: '2026-07-11'`), and that made the whole
/// suite expire. The Agenda pane opens on the Calendar, which draws the *current* month — so once
/// the clock passed into August, a note due 2026-07-11 was simply not on screen, and
/// `App.flow.test.ts` went red for a reason that had nothing to do with the code. A test that
/// fails on a date gets deleted rather than fixed, which costs the coverage it was bought for.
///
/// Clamping to the month is the load-bearing part: "visible on this month's calendar" is what both
/// `pnpm dev` and the flow test actually depend on, and an unclamped `today − 3` falls off the
/// grid for the first three days of every month — a flake that would appear ten times a year and
/// be blamed on anything else.
function dayInThisMonth(offset: number): string {
  const now = new Date();
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const day = Math.min(Math.max(now.getDate() + offset, 1), lastDay);
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${String(day).padStart(2, '0')}`;
}

const notes: ObjectMeta[] = [
  makeNote({
    preview: 'GAE lambda interacts badly with inner-loop adaptation',
    status: 'doing',
    tags: ['meta-rl'],
    props: { project: 'alpha' },
  }),
  makeNote({
    preview: 'Draft the trust-region clipping ablation',
    status: 'todo',
    start: dayInThisMonth(-1),
    due: dayInThisMonth(4),
    hard: true,
    props: { project: 'alpha' },
  }),
  makeNote({
    preview: 'Reply to reviewer 2',
    status: 'todo',
    due: dayInThisMonth(-3),
    hard: true,
    tags: ['neurips'],
    vault: 'lab',
  }),
  makeNote({
    preview: 'Read the Muesli paper',
    status: 'todo',
    tags: ['reading'],
    props: { project: 'beta' },
  }),
  makeNote({ preview: 'Ship the second renderer', status: 'done', props: { project: 'beta' } }),
  makeNote({
    preview: 'Weekly sync notes',
    start: `${dayInThisMonth(0)}T14:30`,
    due: `${dayInThisMonth(0)}T15:00`,
    tags: ['meeting'],
    vault: 'lab',
  }),
  makeNote({
    preview: 'figure_3_final.pdf',
    type: 'asset',
    assets: ['sha256:deadbeef'],
    props: { project: 'alpha' },
  }),
  makeNote({
    preview: 'poster_v2.png',
    type: 'asset',
    assets: ['sha256:cafebabe'],
    props: { project: 'beta' },
  }),
  makeNote({
    preview: 'Architecture sketch',
    title: 'Architecture sketch',
    props: { view: 'board', project: 'alpha' },
  }),
];

// A deterministic 64-hex string from a name, so re-ingesting the same file name
// yields the same reference (mock stand-in for content-addressing).
function fakeHash(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h.toString(16).padStart(8, '0').repeat(8);
}

/// The same, over **bytes** — which is what content-addressing actually means.
///
/// `ingest` used to hash the *filename* and throw the bytes away, so no test could tell a photo
/// that arrived from one that arrived empty. That is not a hypothetical: every photo taken on the
/// phone was stored as zero bytes for days (`known-issues.md`), `ingest` hashed the empty string,
/// and every capture produced the same reference — a defect the entire suite was structurally
/// blind to. Hashing the bytes makes the arrival observable.
function fakeHashBytes(bytes: Uint8Array): string {
  let h = 0;
  for (let i = 0; i < bytes.length; i += 1) h = (Math.imul(31, h) + bytes[i]) | 0;
  // Length is folded in so a truncated payload cannot collide with the whole one.
  h = (Math.imul(31, h) + bytes.length) | 0;
  return (h >>> 0).toString(16).padStart(8, '0').repeat(8);
}

/// References whose bytes this mock has actually been given, so `asset_status` can answer
/// `has_blob` honestly for them. Everything else stays `false`, which is what the fixture notes'
/// `sha256:deadbeef` placeholders rely on.
const blobs = new Map<string, number>();

/// Bytes received per chunked-upload session, so `ingest_chunk`'s running total is real rather
/// than invented and `ingest_finish` can address the assembled file by what actually arrived.
const mockChunkSessions = new Map<string, number>();

function valueOf(n: ObjectMeta, key: string): string {
  switch (key) {
    case 'type':
    case 'kind':
      return n.type;
    case 'status':
      return n.status ?? '';
    case 'title':
      return n.title ?? '';
    case 'due':
      return n.due ?? '';
    case 'start':
      return n.start ?? '';
    case 'tags':
      return n.tags.join(', ');
    default: {
      const v = n.props[key];
      return v == null ? '' : String(v);
    }
  }
}

// The board/agenda/recent commands filter to `Kind::Note` in the query layer —
// an asset is a blob a note references, not something you plan. Mirror that here
// so the mock backend answers like the real one. `search`/`gallery` still see
// assets, which is how you find one (and how the `/` menu inserts a reference).
/** A discussion message: an ordinary note carrying a well-formed `thread_of`. Mirrors
 *  `fm_app::thread::is_message` — the value must *parse as a reference*, so a note whose
 *  `thread_of` holds a stray word (a board drop, a typo) is still an ordinary note. */
const isMessage = (n: ObjectMeta) =>
  typeof n.props?.thread_of === 'string' &&
  /^note:[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{26}$/.test(n.props.thread_of as string);

/** A proposal: an ordinary note carrying a well-formed `proposes: branch:<name>`. Mirrors
 *  `fm_app::thread::is_proposal` (and `fm_model::parse_branch_ref`) — a non-empty name with no
 *  internal whitespace, surrounding whitespace tolerated — so a stray word in `proposes` leaves
 *  the note ordinary. */
const isProposal = (n: ObjectMeta) =>
  typeof n.props?.proposes === 'string' && /^branch:\s*\S+\s*$/.test(n.props.proposes as string);

/** A first-class discussion: a note that is the root of its own thread (`thread_of` points at
 *  itself). Mirrors `fm_app::thread::is_discussion_root`. Being a well-formed `thread_of`, it is
 *  already a message for `isNote`, so it drops out of the planning views for free. */
const isDiscussion = (n: ObjectMeta) => n.props?.thread_of === `note:${n.id}`;

/** What the planning views show. Mirrors `fm_app::thread::notes_base()`: not an asset, not a
 *  discussion message, and not a proposal. **Keep these in step** — a mock that disagrees with
 *  the server is a mock that hides a server bug (and vice versa). */
// …and not a logged entry: a note carrying `log` is kept out of every planning view
// (`decisions.md#data`, 2026-10-11).
const isNote = (n: ObjectMeta) =>
  n.type !== 'asset' && !isMessage(n) && !isProposal(n) && !n.props?.log;

/// The one property/value the mock's saved **board** view filters out — i.e. the column a test
/// should find missing from `run_view('Active')` and present on the built-in board.
///
/// Exported so a test names it from here rather than hardcoding a status: what matters about that
/// column is that *a view removed it*, not which one it is. The board is group-by-anything and the
/// UI carries no status literals; a test that spelled one would be asserting the wrong thing.
export const MOCK_VIEW_HIDDEN = { key: 'status', value: 'done' } as const;

function buildBoard(groupBy: string): Board {
  // A template is not a task, whatever status it carries for the notes made from it.
  const sorted = notes
    .filter((n) => isNote(n) && !n.tags.includes('template'))
    .sort((a, b) => b.created.localeCompare(a.created));
  const cols = new Map<string, Column>();
  for (const n of sorted) {
    const value = valueOf(n, groupBy);
    if (!cols.has(value)) {
      cols.set(value, { value, label: value === '' ? '(none)' : value, cards: [] });
    }
    cols.get(value)!.cards.push(n);
  }
  return { group_by: groupBy, columns: [...cols.values()] };
}

/** What `set_property` would answer as `previous`: the value in the form it reads back. */
function getProp(id: string, key: string): string | null {
  const n = notes.find((x) => x.id === id);
  if (!n) return null;
  const v =
    key === 'tags'
      ? n.tags.join(', ')
      : key === 'status' || key === 'title' || key === 'due' || key === 'start'
        ? (n as unknown as Record<string, string | null>)[key]
        : n.props?.[key];
  return v ? String(v) : null;
}

/** Notes deleted in this mock session — what Recently deleted lists. */
const mockDeleted: { id: string; vault: string; title: string; file: string }[] = [];

function setProp(id: string, key: string, value: string): void {
  const n = notes.find((x) => x.id === id);
  if (!n) return;
  switch (key) {
    case 'status':
      n.status = value || null;
      break;
    case 'type':
    case 'kind':
      n.type = value || 'note';
      break;
    case 'title':
      n.title = value || null;
      break;
    // Mirror `apply_property`: a stamp is `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`,
    // empty clears, and anything else is REJECTED. The mock has to refuse what
    // the Rust refuses, or the UI tests pass against a backend that doesn't exist.
    case 'due':
      n.due = parseStampOrThrow('due', value);
      break;
    case 'start':
      n.start = parseStampOrThrow('start', value);
      break;
    case 'tags':
      // Comma only, matching `apply_property` — this file's own rule is that the mock must refuse
      // what the Rust refuses, or the UI suite passes against a backend that does not exist. When
      // tags became comma-separated so a tag could contain a space, this arm was left behind and
      // every UI test kept splitting on whitespace.
      n.tags = value
        ? value
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
        : [];
      break;
    default:
      if (value) n.props[key] = value;
      else delete n.props[key];
  }
  n.updated = new Date().toISOString();
}

function captureNote(body: string, vault = ''): ObjectMeta {
  const n = makeNote({ preview: body, vault: mockVault(vault).name });
  notes.unshift(n);
  // Keep what was written, as the server does — a note captured with text reads back that text,
  // not the shared sample (which undoing a deletion would otherwise "restore"). A blank note reads
  // back blank, as it does on the server (2026-10-27, *a blank note is not kept*).
  bodyOverrides.set(n.id, body);
  return n;
}

// A representative body for whichever note is opened, so the read view shows
// markdown + inline math + a mermaid diagram + a missing asset in browser dev.
// Exported so the render test suite can assert against the exact body that ships
// in `pnpm dev`, keeping the test tied to what a user actually sees.
export const SAMPLE_BODY = [
  '# GAE and inner-loop adaptation',
  '',
  'The GAE lambda interacts badly with inner-loop adaptation. With $\\lambda = 0.95$',
  'the advantage estimate leaks across the meta-update boundary:',
  '',
  '$$A_t = \\sum_{l=0}^{\\infty} (\\gamma\\lambda)^l \\delta_{t+l}$$',
  '',
  '```mermaid',
  'graph LR; sample --> inner_loop --> meta_update --> sample',
  '```',
  '',
  '![trust-region figure](asset:sha256-deadbeef)',
  '',
  // A reference to another note, alongside the asset reference above — the two
  // are deliberately the same shape. `MOCK…0001` is the clipping-ablation note.
  'Follow-up on [the clipping ablation](note:M0CK0000000000000000000001).',
  '',
  '- pin `unicode61 remove_diacritics 2`',
  '- measure the worst case',
].join('\n');

// A blank Excalidraw scene — what a board note's body looks like before anything
// is drawn (the real backend stores the same shape).
const EMPTY_BOARD =
  '{"type":"excalidraw","version":2,"source":"formicaria","elements":[],"appState":{},"files":{}}';

const bodyOverrides = new Map<string, string>();

/// A cheap stand-in for the server's sha256 body version. It only has to be *a function of
/// the body* — the mock is the only thing that ever compares it with itself — so it says what
/// it is rather than pretending to be sha256.
function mockVersion(body: string): string {
  let h = 0;
  for (let i = 0; i < body.length; i++) h = (Math.imul(31, h) + body.charCodeAt(i)) | 0;
  return `mock-${(h >>> 0).toString(16)}`;
}

function noteDetail(id: string): NoteDetail | null {
  const n = notes.find((x) => x.id === id);
  if (!n) return null;
  const body =
    bodyOverrides.get(id) ??
    (n.props.view === 'board'
      ? EMPTY_BOARD
      : n.type === 'asset'
        ? `# ${n.title ?? n.preview}\n\n${n.preview}`
        : SAMPLE_BODY);
  return { ...n, body, version: mockVersion(body) };
}

// Backing up is inert here — there is no vault to push — but the remote is
// remembered so the setup flow stays exercisable under `pnpm dev`: save a URL and
// watch the panel change what it promises.
// Two vaults, so `pnpm dev` exercises the plural: badges, the filter, and a backup
// panel that is a list rather than a form. The first is the default, as in the real
// config. Identity starts null on both, like a machine with no git config, so the
// identity question is on screen rather than on the path only configured users see.
// Where each vault's media would go, and whether this machine can unlock any of it. Mutable so
// the backup panel's restic fields can be developed against the mock, exactly like `gitVaults`.
const mockRestic: Record<string, string | null> = {};
let mockResticPassword = false;
// When each vault was last snapshotted here. Empty at start, so the first thing `pnpm dev` shows
// is the "never backed up" state — the one that should worry somebody and therefore the one worth
// having on screen by default.
const mockLastBackup: Record<string, string> = {};

const gitVaults: Array<{
  name: string;
  remote: string | null;
  identity: { name: string; email: string } | null;
}> = [
  { name: 'personal', remote: null, identity: null },
  { name: 'lab', remote: null, identity: null },
];

/** Folders of watch files the mock has imported, so a second import adds nothing — as the real one. */
const mockFitImported = new Set<string>();

/** The vaults `list_vaults` reports. Mutable: `create_vault` appends, so the first-run
 *  screen's success path is developable without a backend. */
// `git_assets_max` is mutable here because `set_git_assets_max` writes it — the mock models the
// setting round-tripping, which is the only way the Settings field can be developed against it.
// `personal` starts off (the real default) and `lab` starts on, so both states are on screen.
// `label` is what a vault is *called* when it has a remote (the repository name); `name` stays the
// identity. `lab` carries one and `personal` does not, so both paths are on screen under `pnpm dev` —
// the same reason `personal` starts with assets off and `lab` starts on.
let mockVaults: Array<{
  name: string;
  path: string;
  git_assets_max: number | null;
  git_sound?: boolean;
  git_video?: boolean;
  supervision: { collect: boolean; publish: boolean };
  restic_repo: string | null;
  label: string | null;
  identity: { name: string; email: string } | null;
}> = [
  // **Both vaults carry an identity, and the default one must.** The welcome screen gates on
  // `vaults[0].identity`, and the rest of this mock describes a notebook already in use — notes,
  // boards, saved views, unpushed commits. A returning user has told git who they are, so leaving
  // this null would put a first-run screen in front of every test and every `pnpm dev` session,
  // which is a premise the mock does not otherwise hold. `Welcome.svelte`'s own tests supply the
  // null case; `create_vault` and `restore_vault` below still produce one, which is the honest
  // place for it.
  {
    name: 'personal',
    path: '/home/you/notes',
    git_assets_max: null,
    supervision: { collect: true, publish: false },
    restic_repo: null,
    label: null,
    identity: { name: 'Ada Lovelace', email: 'ada@example.org' },
  },
  {
    name: 'lab',
    path: '/home/you/lab-notes',
    git_assets_max: 2_000_000,
    supervision: { collect: true, publish: false },
    restic_repo: null,
    label: 'lab-notes',
    identity: { name: 'Ada Lovelace', email: 'ada@example.org' },
  },
];

/** The size grammar the Rust accepts, mirrored so the mock refuses what the backend refuses. */
function parseSize(text: string): number | null {
  const t = text.trim().toLowerCase();
  if (!t || t === 'off' || t === 'none') return null;
  const m = /^([0-9]*\.?[0-9]+)\s*(b|kb|mb|gb|kib|mib|gib)?$/.exec(t);
  if (!m)
    throw new Error(
      `${JSON.stringify(text)} is not a size — try 2MB, 500kB, or leave it empty for none`,
    );
  const mult: Record<string, number> = {
    '': 1,
    b: 1,
    kb: 1e3,
    mb: 1e6,
    gb: 1e9,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
  };
  const n = Math.round(parseFloat(m[1]) * mult[m[2] ?? '']);
  // The backend refuses above the ceiling (`Descriptor::set_git_assets_max`), so the mock must
  // too — otherwise `pnpm dev` can reach a configuration the product forbids, which is the exact
  // drift this file's header promises not to have.
  if (n > GIT_ASSETS_CEILING) {
    throw new Error(
      `${humanSize(n)} is larger than ${humanSize(GIT_ASSETS_CEILING)} — without git-lfs an ` +
        `attachment that size is permanent history and most hosts refuse the push outright. ` +
        `Leave the heavy ones to the backup snapshot.`,
    );
  }
  return n;
}

/** Resolve a vault by name; empty means the default. Unknown throws, exactly as the
 *  real backend refuses — a typo must not quietly write into another audience. */
function mockVault(name: unknown): (typeof gitVaults)[number] {
  const n = String(name ?? '').trim();
  if (!n) return gitVaults[0];
  const v = gitVaults.find((x) => x.name === n);
  if (!v) throw new Error(`no vault named '${n}'`);
  return v;
}

/**
 * The in-memory backend for `pnpm dev` and Vitest.
 *
 * **Every arm binds its value to the real DTO type before the `as T`.** The cast itself is
 * forced by the generic signature and cannot go away — but it is exactly what let this file
 * drift: it kept a top-level `restic_repo` long after restic became per-vault, and `tsc` said
 * nothing, so UI tests passed against a shape the Rust never sends. Binding first means a
 * mock that answers the wrong shape fails `check-ui` rather than a user.
 */
// The study-assistant on/off setting, mocked (the real one is a per-device launcher setting served
// by fm-serve, not a vault command).
/** This device's name for its Myrme, once one is set; until then the platform's own word. */
let mockDeviceName: string | null = null;
let mockAgentEnabled = false;
let mockPaperSeq = 1;
/** Themes the mock vault holds. Empty by default: a vault that has never been themed is the
 *  ordinary case, and a component must render correctly with nothing here. */
let mockThemes: ThemeInfo[] = [];
const mockThemeCss = new Map<string, string>();
let mockSavedViews: ViewInfo[] = [
  { name: 'Recent notes', renderer: 'timeline', group_by: null },
  { name: 'Active', renderer: 'board', group_by: 'status' },
];
// **The assistant's capability, modelled separately from its switch.** The mock answered only
// `enabled`, so the panel's "can this machine run it at all" branch was never exercised — the same
// shape of gap that twice before let a defect through because the mock was too polite to fail.
// Flip this to see the not-installed row the way a released build shows it.
let mockAgentInstalled = true;
let mockTranscribeEnabled = false;
let mockListeningBetter = false;
/** What the mock's speech model "hears" — tests set it with `setMockDictation`. */
let mockDictation = 'Cinque uova, 500 grammi di mascarpone.';
export function setMockDictation(text: string, transcribe = true) {
  mockDictation = text;
  mockTranscribeEnabled = transcribe;
}
// The whisper runtime is a **second** capability, and the panel branches on it separately: the
// assistant can be perfectly installed while audio transcription still has nothing behind it.
// Flip this to see the row that names what is missing instead of offering a switch.
let mockTranscribeAvailable = true;
// **Not provisioned by default**, so `pnpm dev` opens on the state a new user actually meets: the
// assistant is available but its model has not been downloaded, which is the screen that asks
// before spending gigabytes. A mock that starts fully provisioned would hide the whole flow.
let mockProvisioned = false;

// **The version this folder would go back to.** Set, because a folder that has never been updated
// has no way back and would show no control at all — and the control is the thing being developed.
let mockPreviousVersion: string | null = 'v0.5.1';

// **A newer version exists**, so the install rows are what `pnpm dev` opens on — the same reason
// `mockProvisioned` starts false: a mock that starts up to date would hide the whole flow.
const mockAvailableVersion: string | null = 'v0.6.1';
let mockUpdateCheck = true;
let mockMail: import('./ipc').MailStatus = {
  configured: false,
  connected: false,
  email: '',
  label: 'formicaria',
  since: '',
  vault: 'personal',
  read: 0,
  lastChecked: 0,
  reading: false,
  last: null,
};
function mockMailStatus(): import('./ipc').MailStatus {
  return { ...mockMail };
}
let mockCalendarFeeds: import('./ipc').CalendarFeed[] = [];
let mockCalendarOffset = '+08:00';
function mockCalendars(): import('./ipc').Calendars {
  return {
    offset: mockCalendarOffset,
    zone: mockCalendarOffset || 'Asia/Tokyo',
    system: 'Asia/Tokyo',
    lastChecked: 0,
    pulling: false,
    feeds: mockCalendarFeeds,
  };
}
let mockBrowser = {
  supported: true,
  installed: false,
  version: null as string | null,
  open_in_it: true,
  block_ads: false,
  web_push: false,
  side_tabs: false,
  pinned: '153.7.0esr',
  update_ready: false,
  running: false,
  kit_current: false,
  busy: false,
  phase: '',
  done: 0,
  total: null as number | null,
  error: null as string | null,
  folder: '~/.config/formicaria/browser',
};
let mockUpdateProgress: {
  stage: 'manifest' | 'download' | 'unpack' | 'ready' | 'failed';
  done: number;
  total: number | null;
  error: string | null;
} | null = null;

function mockUpdateStatus() {
  return {
    can_check: true,
    can_install: true,
    why: '',
    current: 'v0.6.0',
    available: mockAvailableVersion,
    previous: mockPreviousVersion,
    can_go_back: mockPreviousVersion !== null,
    checking: false,
    check: mockUpdateCheck,
    last_check: 0,
    error: null,
    progress: mockUpdateProgress,
    page: 'https://github.com/formicaria-org/formicaria/releases/latest',
    updated_by: null,
  };
}
let mockProvisioning: {
  stage: 'runtime' | 'model' | 'projector' | 'ready' | 'failed';
  done: number;
  total: number | null;
  error: string | null;
} | null = null;

/// **A backend that can misbehave, because the real one does.**
///
/// The mock answered every command, always, immediately — so every rejection, slow-start and
/// no-answer-at-all path in the UI was untested by construction, and the one that mattered shipped:
/// a `list_vaults` that never answered rendered a blank screen on a user's phone, and a
/// `list_vaults` that *refused* rendered the first-run "create your first vault" form at someone
/// with ten vaults. `known-issues.md` already argued the general case for one hand-written guard —
/// *"a mock that quietly accepts a write the backend would refuse is how the UI's rejection path
/// stays untested until a user finds it"* — this is that argument made into a mechanism.
///
/// Test-only: nothing in the app calls it, and with no faults registered `handle` behaves exactly
/// as it always did.
export type Fault = {
  /// The dispatch command name to interfere with, e.g. `list_vaults`.
  cmd: string;
  /// `reject` fails it, `hang` never settles (the phone's actual symptom), `delay` answers
  /// late, `offline` fails it the way an absent server does.
  ///
  /// **`offline` is not `reject` with a different message.** `fetch` rejects with a
  /// `TypeError` when nothing answers and *resolves* non-ok when the server refuses, and the
  /// app now tells those apart — one means "formicaria has stopped, start it again", the
  /// other means "it is running and said no". Until this existed the suite could not reach
  /// the state issue #2 was reported in, which is why nothing caught that the app had no way
  /// to say the server was gone.
  mode: 'reject' | 'hang' | 'delay' | 'offline';
  message?: string;
  ms?: number;
  /// Apply to this many calls, then let the command succeed. Omitted = forever.
  times?: number;
};
/// Make `record_unrecorded` answer the way a git refusal does: notes found, nothing committed, a reason.
/// The `Fault` machinery cannot express this — it is not an error, it is a *successful* reply that says
/// no, which is exactly why the UI mistook it for "nothing to do". Test-only.
let recordRefused = false;
export function setRecordRefused(on: boolean) {
  recordRefused = on;
}
/// Conflicts the mock cannot invent for itself: the marker-less kinds (delete/modify), which are the
/// ones the UI has to offer a *side* for rather than an editor. Test-only.
let mockConflicts: ConflictInfo[] = [];
export function setConflicts(list: ConflictInfo[]): void {
  mockConflicts = list.map((c) => ({ ...c }));
}
/// Notes the app forgot it wrote, per vault. Test-only.
/// Identical-note families. Test-only; the mock has no scan of its own.
let mockDuplicates: DuplicateFamily[] = [];
export function setDuplicates(list: DuplicateFamily[]): void {
  mockDuplicates = list.map((f) => ({ ...f }));
}
let mockUnopenedVaults: string[] = [];
/// Configured vaults that would not open, as `name: why`. Test-only.
/// Vault folders on this device that are not in the list. Empty by default, because a desktop —
/// which is what every test renders — has no managed root and so never has any.
let mockRecoverable: Array<{ name: string; path: string; notes: number }> = [];
export function setRecoverable(list: Array<{ name: string; path: string; notes: number }>): void {
  mockRecoverable = list.map((r) => ({ ...r }));
}

export function setUnopenedVaults(list: string[]): void {
  mockUnopenedVaults = [...list];
}
let mockUnrecorded: Unrecorded[] = [];
export function setUnrecorded(list: Unrecorded[]): void {
  mockUnrecorded = list.map((u) => ({ ...u }));
}

/// **When each vault last saved anything**, as epoch seconds — the elapsed-time signal.
///
/// Two vaults, two states, because one of each is the only way the rule is visible in a `pnpm dev`
/// session: `personal` saved minutes ago and must stay silent, `lab` has not saved in **thirty-nine
/// days**, the real number from the freeze that put this surface in the plan.
///
/// Mutable, and `commit` moves it: a chip that says "39 days since a save" and then goes on saying
/// it after you press Back up is the same false alarm the "not in history" count was (2026-08-24),
/// and a mock that cannot express the *clearing* is one no test can pin it against.
/// Recomputed rather than snapshotted, so `reset()` restores *"39 days before now"* and not
/// "39 days before whenever this module was imported" — the ages are the whole point of it.
const freshLastCommits = (): Record<string, number | null> => ({
  personal: Math.floor(Date.now() / 1000) - 300,
  lab: Math.floor(Date.now() / 1000) - 39 * 86_400,
});
let mockLastCommits: Record<string, number | null> = freshLastCommits();
/// When each vault's notes last *left the device*, and how much has not.
///
/// Empty by default, which the `last_commits` arm reads as "as fresh as its last save" — i.e. a
/// vault that is fully backed up. That is the right default for every test that is not about this:
/// seeding it with an age instead would put the backup chip on screen in all of them, which is the
/// mirror of the mistake `freshLastCommits` documents above.
let mockAssetBatches: Array<{ cap: number; count: number; bytes: number }> = [];
/// Test-only: the steps a staged backup would take for this vault.
export function setAssetBatches(b: typeof mockAssetBatches): void {
  mockAssetBatches = b.map((x) => ({ ...x }));
}
let mockLastSent: Record<string, number | null> = {};
let mockUnsent: Record<string, number | null> = {};
/// Notes a merge brought back. One row, on the note the fixtures already carry, so the panel's
/// kept section has something true to render.
let mockKept: Array<{ path: string; id: string | null; vault: string; title: string | null }> = [];
/// Test-only: seed the kept list.
export function setKept(list: typeof mockKept): void {
  mockKept = list.map((k) => ({ ...k }));
}

/// Test-only: say when each vault last saved, or `null` for "never".
export function setLastCommits(saves: Record<string, number | null>): void {
  mockLastCommits = { ...saves };
}

/// Test-only: say when each vault's notes last left the device, and how much has not.
///
/// Two maps rather than one, because the states are independent and the interesting ones are the
/// mismatches: sent long ago with nothing waiting is *fine*, and sent recently with work waiting
/// is fine too. `null` in either means "no such moment / nothing to count" — never sent.
export function setLastSent(
  sent: Record<string, number | null>,
  unsent: Record<string, number | null>,
): void {
  mockLastSent = { ...sent };
  mockUnsent = { ...unsent };
}

/// Set (or clear) the **default** vault's committer — what the welcome screen gates on.
///
/// The fixtures describe a notebook already in use, so `personal` carries an identity and the
/// welcome screen stays out of the way of every other test. This is how a test says "nobody has
/// told git who they are yet" without a second mock of `list_vaults`, in the same shape as
/// [`faults`]. Call it from `beforeEach`: module state outlives a test.
export function setMockIdentity(identity: { name: string; email: string } | null): void {
  mockVaults[0].identity = identity;
  const git = gitVaults.find((v) => v.name === mockVaults[0].name);
  if (git) git.identity = identity;
}

/// Which OS `get_config` should claim to be running on.
///
/// Defaults to the desktop shape, because that is what almost every test wants and a suite that
/// silently ran as a phone would assert the wrong things everywhere. Flip it to `'ios'` to reach
/// the sideload notice, `'android'` for the other phone. Call it from `beforeEach`: module state
/// outlives a test, and [`reset`] puts it back.
let mockPlatform = 'linux';
export function setPlatform(os: string): void {
  mockPlatform = os;
}

/// Why this device cannot read a label, as `label_reader` would say it; empty when it can.
/// Test-only: how a test stands on a phone whose model is not fit for it.
let mockLabelWhy = '';
export function setLabelReader(why: string): void {
  mockLabelWhy = why;
}

/** **What an audio file's tags say**, by filename, for `ingest` to put on its asset note the way
 *  `fm-core::audio` does (2026-11-13). A file not named here is audio with no tags: its MIME only.
 *  Tests set it; `reset()` clears it. */
const mockAudioTags = new Map<string, Record<string, string | number>>();
export function setAudioTags(name: string, tags: Record<string, string | number>): void {
  mockAudioTags.set(name, tags);
}
const AUDIO_MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/m4a',
  flac: 'audio/x-flac',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  wav: 'audio/x-wav',
};

let mockFaults: Fault[] = [];
export function faults(list: Fault[]): void {
  mockFaults = list.map((f) => ({ ...f }));
}
/// Call from `beforeEach`: module state outlives a test, because vitest isolates per *file*, not
/// per test — the trap `known-issues.md` records for `bodyOverrides` and the `seq` counter.
///
/// Deliberately does **not** touch the note list; use [`reset`] for that.
export function clearFaults(): void {
  mockFaults = [];
  mockLabelWhy = '';
  mockConflicts = [];
  mockUnrecorded = [];
  mockUnopenedVaults = [];
  mockDuplicates = [];
}

/// The nine fixture notes exactly as they were built at import, so [`reset`] can put them back
/// **without re-running `makeNote`** — which would mint new ids and re-stamp `created`/`updated`
/// from a later `Date.now()`, shifting the dates other tests group by. Snapshot, not recipe.
const FIXTURES = notes.map((n) => JSON.parse(JSON.stringify(n)) as ObjectMeta);

/// **The tracker's demo data is in `pnpm dev` and not in the test suite.** A fortnight of entries
/// and four more views would change what every existing test counts, so a test that wants them
/// asks ([`seedTrackerDemo`]) and `reset()` takes them away again.
let trackerOn = false;
export function seedTrackerDemo(): void {
  if (trackerOn) return;
  trackerOn = true;
  tracker.seedTracker(notes);
}
if (import.meta.env.MODE !== 'test') seedTrackerDemo();
const FIXTURE_SEQ = seq;
/// The vault list as imported. `create_vault`/`forget_vault` mutate `mockVaults` in place, so a
/// test that creates one leaks it into every later test in the file unless `reset()` puts it back.
const FIXTURE_VAULTS = JSON.parse(JSON.stringify(mockVaults)) as typeof mockVaults;

/// Put the mock back to its just-imported state.
///
/// **The gap this closes.** There was no way to undo a seeded note. `clearFaults()` deliberately
/// leaves `notes` and `bodyOverrides` alone, and neither was exported, so a test that added 500
/// notes leaked them into every later test *in the same file* — which is why no test had ever
/// tried. A suite that cannot seed a realistic vault cannot test the app at the size the owner
/// actually runs it.
/// **Every mutable cell in this module, or the name is a lie.** The first version restored the
/// notes and forgot `recordRefused`, `mockVaults`, `mockAgentEnabled` and `mockTranscribeEnabled` —
/// so a test that turned the agent on, or refused a recording, silently changed the starting
/// conditions of every later test in the same file. That is the precise trap the comment on
/// `clearFaults` warns about, reintroduced by the function written to fix it.
/// Test-only: formicaria's browser open (or not) with this formicaria's kit (or an older one), as
/// `browser_status` says it; what decides whether a page shows its own ⚙ Settings.
export function setBrowserRunning(running: boolean, kitCurrent: boolean): void {
  mockBrowser = { ...mockBrowser, running, kit_current: kitCurrent };
}

let mockDiary: { on: boolean; lines: unknown[] } = { on: true, lines: [] };
const diaryStatusNow = () => ({
  on: mockDiary.on,
  bytes: mockDiary.lines.length ? 2048 * mockDiary.lines.length : 0,
  days: mockDiary.lines.length ? 1 : 0,
  since: mockDiary.lines.length ? '2026-11-20' : null,
  keep_days: 90,
});
/** For tests: what the pages told the diary. */
export const diaryLines = () => [...mockDiary.lines];

export function reset(): void {
  mockDiary = { on: true, lines: [] };
  mockBrowser = { ...mockBrowser, running: false, kit_current: false };
  mockDeleted.length = 0;
  mockHistory.clear();
  mockClockZone = '';
  mockPrivacy = freshPrivacy();
  mockMediaJobs = [];
  mockSoundRefs.clear();
  for (const k of Object.keys(mockBlobs)) delete mockBlobs[k];
  for (const k of Object.keys(mockHeld)) delete mockHeld[k];
  mockMediaAsks.length = 0;
  mockSubsonic = { on: false, user: 'formicaria', password: '', shared: false };
  clearFaults();
  notes.length = 0;
  notes.push(...FIXTURES.map((n) => JSON.parse(JSON.stringify(n)) as ObjectMeta));
  bodyOverrides.clear();
  mockRecoverable = [];
  blobs.clear();
  mockAudioTags.clear();
  mockFitImported.clear();
  acceptedProposals.clear();
  seq = FIXTURE_SEQ;
  recordRefused = false;
  mockAgentEnabled = false;
  mockTranscribeEnabled = false;
  mockVaults = JSON.parse(JSON.stringify(FIXTURE_VAULTS)) as typeof mockVaults;
  // `commit` moves these, so a test that backs up leaks a freshly-saved `lab` into every later
  // test in the file — which would silently disarm the elapsed-time chip for all of them.
  mockLastCommits = freshLastCommits();
  mockLastSent = {};
  mockUnsent = {};
  mockAssetBatches = [];
  mockKept = [];
  mockPlatform = 'linux';
  trackerOn = false;
}

/// Fill the vault to a realistic size.
///
/// The phone's problems are size problems — a full-corpus scan is free at nine notes and is
/// seconds at a few thousand — so a suite that only ever sees nine notes cannot see them at all.
/// Notes are pushed directly rather than through `handle('capture')`: seeding is setup, and it
/// should not be the thing under test (the same reasoning as `fm-core/tests/perf.rs`, which writes
/// its 10k notes straight to disk so only the query is timed).
///
/// Returns the ids in creation order, so a test can open a known one.
export function seed(opts: { notes?: number; bodyBytes?: number; vault?: string } = {}): string[] {
  const count = opts.notes ?? 0;
  const vault = opts.vault ?? 'personal';
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    // Varied on purpose: every note identical would let a grouping or sort regression pass.
    const n = makeNote({
      preview: `seeded note ${i} about gradients and estimators`,
      title: `Seeded ${i}`,
      status: ['todo', 'doing', 'done'][i % 3],
      tags: i % 4 === 0 ? ['seeded'] : [],
      vault,
    });
    notes.push(n);
    ids.push(n.id);
  }
  if (opts.bodyBytes && ids.length) {
    // One genuinely large note, on the first seeded id. Not `'x'.repeat(n)`: a body of identical
    // bytes lets a renderer or a diff regress invisibly, and the editor path we care about is
    // "many lines", not "one enormous line".
    const line = 'The advantage estimate leaks across the meta-update boundary. ';
    const lines: string[] = [];
    let size = 0;
    for (let i = 0; size < opts.bodyBytes; i += 1) {
      const l = `${i}. ${line}`;
      lines.push(l);
      size += l.length + 1;
    }
    bodyOverrides.set(ids[0], lines.join('\n'));
  }
  return ids;
}

export async function handle<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  // `'*'` matches every command, which is the only faithful way to express *the server is
  // gone*: a stopped process does not fail one route and answer another, and the app's own
  // "has it stopped" rule needs consecutive failures precisely so that a single route
  // failing is not mistaken for absence. Without this a test could only ever produce the
  // partial outage, which is the case that must *not* raise the alarm.
  const fault = mockFaults.find((f) => f.cmd === cmd || f.cmd === '*');
  if (fault) {
    if (fault.times !== undefined) {
      if (fault.times <= 1) mockFaults = mockFaults.filter((f) => f !== fault);
      else fault.times -= 1;
    }
    if (fault.mode === 'hang') return new Promise<T>(() => {});
    if (fault.mode === 'reject') throw new Error(fault.message ?? `${cmd}: refused`);
    // The exact shape a browser produces when nothing is listening — Safari words it
    // "Load failed", Chrome "Failed to fetch"; both are a `TypeError`, and that type is
    // what the app keys on rather than the wording.
    if (fault.mode === 'offline') throw new TypeError(fault.message ?? 'Load failed');
    await new Promise((r) => setTimeout(r, fault.ms ?? 5000));
  }
  switch (cmd) {
    // formicaria's own browser: never set up in the mock, and setting it up "finishes" at once, so
    // `pnpm dev` can walk the section without a download.
    case 'browser_status':
    case 'browser_set':
      if (cmd === 'browser_set') {
        if (typeof args.open_in_it === 'boolean') mockBrowser.open_in_it = args.open_in_it;
        if (typeof args.block_ads === 'boolean') mockBrowser.block_ads = args.block_ads;
        if (typeof args.web_push === 'boolean') mockBrowser.web_push = args.web_push;
      }
      return { ...mockBrowser } as T;
    case 'browser_setup':
      mockBrowser = { ...mockBrowser, installed: true, version: '153.7.0esr' };
      return { ...mockBrowser } as T;
    case 'browser_open':
      return { ...mockBrowser } as T;
    // **A folder that has been updated once**, which is the only state where Go back means
    // anything — a fresh download has nothing to go back to, and a mock that started there would
    // hide the whole control.
    case 'update_status':
      // Advance a download a third at a time per poll, so `pnpm dev` walks through the whole panel
      // — getting, bytes, ready — without a server.
      if (mockUpdateProgress?.stage === 'download') {
        const total = mockUpdateProgress.total ?? 0;
        const done = Math.min(total, mockUpdateProgress.done + total / 3);
        mockUpdateProgress = {
          ...mockUpdateProgress,
          done,
          stage: done >= total ? 'ready' : 'download',
        };
      }
      return mockUpdateStatus() as T;

    // Your own calendars. The address is kept and never returned, as on the server.
    case 'calendars':
      return mockCalendars() as T;
    case 'calendar_add': {
      const { label, url, vault } = args as { label: string; url: string; vault: string };
      if (!String(label ?? '').trim())
        throw new Error('give the calendar a short name, such as work');
      if (!/^(https|webcal):\/\//.test(String(url ?? '')))
        throw new Error("paste the calendar's address — it starts with https:// or webcal://");
      mockCalendarFeeds.push({
        label: label.trim(),
        host: String(url).split('://')[1]?.split('/')[0] ?? '',
        vault: vault || 'personal',
        last: null,
      });
      return mockCalendars() as T;
    }
    case 'calendar_remove':
      mockCalendarFeeds = mockCalendarFeeds.filter(
        (f) => f.label !== (args as { label: string }).label,
      );
      return mockCalendars() as T;
    case 'calendar_offset':
      mockCalendarOffset = String((args as { offset: string }).offset);
      return mockCalendars() as T;
    // The command the server calls with the fetched bytes; the UI never does, but the mock answers it
    // so a dispatch arm is never a mock-less surprise.
    case 'calendar_sync':
      return {
        vault: 'personal',
        source: 'work',
        created: 0,
        moved: 0,
        cancelled: 0,
        unchanged: 0,
        past: 0,
        undated: 0,
        noId: 0,
        repeating: 0,
        series: 0,
      } as T;
    // Gmail. No Google here: signing in is simulated by the consent address being "visited".
    // Called by the server with the messages it read; the UI never does, but every arm has a case.
    case 'mail_sync':
      return {
        vault: 'personal',
        messages: 0,
        newConversations: 0,
        updatedConversations: 0,
        invites: { created: 0, moved: 0, cancelled: 0 },
      } as T;
    // The assistant's meeting pass calls these; the UI never does, but every arm has a case.
    case 'mail_conversations':
      return { conversations: [], taken: [], linked: {} } as T;
    case 'propose_note':
      return { id: 'proposal-new', title: 'Proposal: meeting' } as T;
    case 'mail_status':
      return mockMailStatus() as T;
    case 'mail_setup': {
      const a = args as {
        clientId: string;
        clientSecret: string;
        label: string;
        since: string;
        vault: string;
      };
      if (a.clientId && !a.clientId.endsWith('.apps.googleusercontent.com'))
        throw new Error(
          'the client ID ends in .apps.googleusercontent.com — check you copied the whole of it',
        );
      mockMail = {
        ...mockMail,
        configured: mockMail.configured || !!a.clientId,
        label: a.label,
        since: a.since,
        vault: a.vault || 'personal',
      };
      return mockMailStatus() as T;
    }
    case 'mail_connect':
      mockMail = { ...mockMail, connected: true, email: 'reader@example.org' };
      return { url: 'about:blank' } as T;
    case 'mail_read_now':
      mockMail = {
        ...mockMail,
        read: mockMail.read + 3,
        lastChecked: Math.floor(Date.now() / 1000),
        last: {
          at: Math.floor(Date.now() / 1000),
          messages: 3,
          waiting: 3,
          newConversations: 2,
          updatedConversations: 1,
          invites: { created: 1, moved: 0, cancelled: 0 },
        },
      };
      return mockMailStatus() as T;
    case 'mail_disconnect':
      mockMail = { ...mockMail, connected: false, email: '', read: 0, last: null };
      return mockMailStatus() as T;
    case 'calendar_pull':
      mockCalendarFeeds = mockCalendarFeeds.map((f) => ({
        ...f,
        last: {
          at: Math.floor(Date.now() / 1000),
          created: 2,
          moved: 0,
          cancelled: 0,
          unchanged: 0,
          past: 5,
          undated: 0,
          noId: 0,
          repeating: 1,
          series: 2,
        },
      }));
      return mockCalendars() as T;

    case 'update_check':
      return mockUpdateStatus() as T;

    case 'set_update_check':
      mockUpdateCheck = (args as Record<string, unknown>).check === true;
      return mockUpdateStatus() as T;

    case 'update_start':
      mockUpdateProgress = { stage: 'download', done: 0, total: 14_669_973, error: null };
      return mockUpdateStatus() as T;

    case 'update_cancel':
      mockUpdateProgress = null;
      return mockUpdateStatus() as T;

    case 'update_apply':
      return { restarting: true } as T;

    case 'update_rollback': {
      // The real thing restarts into the earlier version; the mock just consumes the way back, so
      // the panel's state afterwards is developable.
      mockPreviousVersion = null;
      return { restarting: true } as T;
    }

    case 'set_assistant_name': {
      // The rule `fm_agent::convo::device_word` applies on a real device.
      const word =
        String(args.name ?? '')
          .trim()
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 24)
          .replace(/-+$/, '') || (isPhone() ? 'phone' : 'laptop');
      mockDeviceName = word;
      return { device: word } as T;
    }
    case 'agent_status':
      return {
        device: mockDeviceName ?? (isPhone() ? 'phone' : 'laptop'),
        enabled: mockAgentEnabled,
        transcribe: mockTranscribeEnabled,
        listening_better: mockListeningBetter,
        listening_better_bytes: 487_601_967,
        installed: mockAgentInstalled,
        why: mockAgentInstalled
          ? ''
          : 'The study assistant runs on Linux today. Everything else in formicaria works normally here — your notes, search, boards and backup are unaffected.',
        transcribe_available: mockTranscribeAvailable,
        transcribe_fetchable: !mockTranscribeAvailable,
        provisioned: mockProvisioned,
        provisioned_bytes: mockProvisioned ? 2_497_281_664 : 0,
        model: mockProvisioned ? 'qwen3-vl-4b' : null,
        update: null,
        unsupported: false,
        provisioning: mockProvisioning,
      } as T;
    case 'remove_agent_model': {
      // The real thing turns the assistant off first, then deletes; the mock does the same so the
      // panel's state after removal is developable.
      const freed = mockProvisioned ? 2_497_281_664 : 0;
      mockAgentEnabled = false;
      mockProvisioned = false;
      mockProvisioning = null;
      return { freed } as T;
    }
    case 'agent_models':
      // The real catalogue's shape, sizes included — the numbers are what `agents/models.toml`
      // records, so the dev build shows the same figures a user would be asked to accept.
      return [
        {
          name: 'qwen3-vl-4b',
          bytes: 2_497_281_664,
          license: 'Apache-2.0',
          vision: true,
          mmproj_bytes: 836_180_256,
          default: true,
        },
        {
          name: 'lfm2.5-1.2b',
          bytes: 1_400_000_000,
          license: 'LFM Open License v1.0',
          vision: false,
          mmproj_bytes: null,
          default: false,
        },
      ] as T;
    case 'update_agent_model':
      // The mock never has a newer model on offer, so there is nothing to accept or decline.
      return { ok: true } as T;
    case 'choose_agent_model':
      // A phone's model switch; the mock has no phone, so there is nothing to switch.
      return { ok: true } as T;
    case 'set_agent':
      // Refuses exactly as the server does, so a test can see the refusal rather than a cheerful ok.
      if (args.enabled && !mockAgentInstalled) {
        throw new Error('The study assistant is not installed on this machine.');
      }
      mockAgentEnabled = Boolean(args.enabled);
      // Model the first enable: turning it on when nothing is provisioned starts a download rather
      // than simply flipping to on. Two ticks of `agent_status` later it is ready — enough for the
      // panel's polling to be developed against something that moves.
      if (mockAgentEnabled && !mockProvisioned) {
        mockProvisioning = { stage: 'model', done: 0, total: 2_497_281_664, error: null };
        setTimeout(() => {
          mockProvisioning = {
            stage: 'model',
            done: 1_200_000_000,
            total: 2_497_281_664,
            error: null,
          };
        }, 400);
        setTimeout(() => {
          mockProvisioned = true;
          mockProvisioning = { stage: 'ready', done: 0, total: null, error: null };
        }, 1200);
      }
      if (!mockAgentEnabled) mockProvisioning = null;
      return { ok: true } as T;
    case 'dictate': {
      // The words a real speech model would answer; refused like the device when transcription
      // is off (the wording is `fm_agent::transcribe::DICTATE_OFF`).
      if (!mockTranscribeEnabled) {
        throw new Error(
          "Dictation uses the assistant's audio transcription. Turn it on in Settings → Study assistant → Audio transcription, then try again once the assistant has started.",
        );
      }
      if (!Number(args.size)) throw new Error('Nothing was recorded.');
      return { text: mockDictation } as T;
    }

    case 'set_listening':
      mockListeningBetter = Boolean(args.better);
      return { ok: true } as T;

    case 'set_transcribe':
      // Refuses like the server: without the runtime staged, turning this on transcribes nothing.
      if (args.transcribe && !mockTranscribeAvailable) {
        throw new Error('The speech-to-text runtime is not on this machine.');
      }
      mockTranscribeEnabled = Boolean(args.transcribe);
      return { ok: true } as T;
    case 'agent_activity_poll':
      return { active: false } as T;
    case 'agents':
      // In the mock, the "enabled" toggle stands in for a live agent, so the @-picker is demoable.
      return { agents: mockAgentEnabled ? ['qwen3-vl-4b'] : [] } as T;
    case 'board': {
      const board: Board = buildBoard(String(args.groupBy));
      return board as T;
    }
    case 'gallery': {
      const assets: ObjectMeta[] = [...notes]
        .filter((n) => n.type === 'asset')
        .sort((a, b) => b.created.localeCompare(a.created));
      return assets as T;
    }
    case 'agenda': {
      const dated: ObjectMeta[] = notes
        .filter((n) => isNote(n) && n.due && n.status !== 'done' && !n.tags.includes('template'))
        .sort((a, b) => (a.due ?? '').localeCompare(b.due ?? ''));
      return dated as T;
    }
    case 'get': {
      const detail: NoteDetail | null = noteDetail(String(args.id));
      return detail as T;
    }
    case 'capture': {
      const meta: ObjectMeta = captureNote(String(args.body), String(args.vault ?? ''));
      return meta as T;
    }
    case 'set_property': {
      const key = String(args.key);
      // Mirror the server's refusal: discussion structure is written by `reply`, never by
      // hand — which is what stops a board grouped by `thread_of` erasing a note on one drag.
      if (key === 'thread_of' || key === 'reply_to') {
        throw new Error(`\`${key}\` is discussion structure — reply to a note instead`);
      }
      const previous = getProp(String(args.id), key);
      setProp(String(args.id), key, String(args.value));
      return { previous } as T;
    }
    // A first-class discussion — a note that is the root of its own thread. Created explicitly
    // because the self-anchor `thread_of` is refused by `set_property` (mirrors the server).
    case 'create_discussion': {
      const title = String(args.title ?? '').trim();
      if (!title) throw new Error('a discussion needs a title');
      const d = makeNote({ preview: '', title, vault: String(args.vault || 'personal') });
      d.props = { thread_of: `note:${d.id}` };
      notes.unshift(d);
      return d as T;
    }
    // Every first-class discussion, most-recently-active first, with a message count and fake
    // participants (the server reads these from git; the mock invents them like `activity` does).
    case 'discussions': {
      const people = ['Ada Lovelace', 'Ravi Kumar'];
      const list = notes
        .filter(isDiscussion)
        .map((r) => {
          const msgs = notes.filter((n) => n.props?.thread_of === `note:${r.id}` && n.id !== r.id);
          const names = [
            ...new Set(msgs.map((m) => people[Number(m.id.replace(/\D/g, '')) % people.length])),
          ];
          const participants = names.map((name) => ({
            name,
            email: `${name.split(' ')[0].toLowerCase()}@example.org`,
          }));
          const last = msgs.reduce((acc, m) => (m.created > acc ? m.created : acc), r.created);
          return { ...r, count: msgs.length, last_activity: last, participants };
        })
        .sort((a, b) => b.last_activity.localeCompare(a.last_activity));
      return list as T;
    }
    // "What links here" — scan bodies for `note:<target>`, mirroring the server's ref scan.
    case 'backlinks': {
      const target = String(args.id);
      const list = notes
        .filter(isNote)
        .filter((n) => n.id !== target)
        .filter((n) => (bodyOverrides.get(n.id) ?? n.preview).includes(`note:${target}`))
        .sort((a, b) => b.updated.localeCompare(a.updated));
      return list as T;
    }
    // **Highlights for `((`** — mirrors `fm_app::study::highlights`: `==words==` outside code in
    // every note's body, the `near` notes first, then the most recently changed.
    case 'highlights': {
      const near = (Array.isArray(args.near) ? args.near : []).map(String);
      const limit = Number(args.limit ?? 200);
      const rank = (id: string) => (near.includes(id) ? near.indexOf(id) : near.length);
      const out: Highlight[] = [];
      const ordered = notes
        .filter(isNote)
        .sort((a, b) => b.updated.localeCompare(a.updated))
        .sort((a, b) => rank(a.id) - rank(b.id));
      for (const n of ordered) {
        const body = noteDetail(n.id)?.body ?? '';
        const prose = body.replace(/(```|~~~)[\s\S]*?\1/g, '').replace(/`[^`\n]*`/g, '');
        for (const m of prose.matchAll(/==(?=\S)((?:(?!\n\s*\n)[\s\S])*?\S)==(?!=)/g)) {
          const line = prose.slice(m.index + m[0].length).split('\n')[0];
          const place = /\]\((asset:[^)\s]+)\)/.exec(line)?.[1];
          out.push({
            note: n.id,
            title: n.title ?? 'Untitled',
            kind: n.kind_key ?? '',
            text: m[1]
              .replace(/\*\*|__|~~|[`*]/g, '')
              .replace(/\s+/g, ' ')
              .trim(),
            ...(place ? { place } : {}),
          });
          if (out.length >= limit) return out as T;
        }
      }
      return out as T;
    }
    // A PDF's highlight (`fm_app::study::highlight_pdf`): the mock keeps no PDF text, so the line has
    // no page; it goes into a note made for it, as on the server when no note points at the PDF.
    case 'highlight_pdf': {
      const hex = /sha256[-:]([0-9a-f]{64})/i.exec(String(args.reference ?? ''))?.[1];
      const text = String(args.text ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .join(' ');
      if (!hex || !text) throw new Error('a PDF and some words are needed');
      const line = `- ==${text}== — [the PDF](asset:sha256-${hex}#search=${encodeURIComponent(text)}&phrase=true)`;
      const [made] = tracker.createNotes(notes, [
        { title: 'Highlights: the PDF', body: `${line}\n`, tags: ['paper'], start: '', props: {} },
      ]);
      bodyOverrides.set(made.id, `${line}\n`);
      return { note: made.id, title: 'Highlights: the PDF', page: null, line, made: true } as T;
    }
    // A page's highlight (`fm_app::study::highlight_page`): the words marked in a note keeping the
    // page (its `source_url`), when its text holds them as written.
    case 'highlight_page': {
      const url = String(args.url ?? '').split('#')[0];
      const words = String(args.text ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .join(' ');
      for (const n of notes.filter(isNote)) {
        if (String(n.props?.source_url ?? '').split('#')[0] !== url) continue;
        const body = noteDetail(n.id)?.body ?? '';
        const at = body.indexOf(words);
        if (!words || at < 0) continue;
        bodyOverrides.set(n.id, `${body.slice(0, at)}==${words}==${body.slice(at + words.length)}`);
        return { note: n.id, title: n.title ?? 'the page' } as T;
      }
      return { note: null, title: '' } as T;
    }
    // Undo a highlight from the browser (`fm_app::study::highlight_undo`).
    case 'highlight_undo': {
      const id = String(args.note ?? '');
      const body = noteDetail(id)?.body ?? '';
      const line = String(args.line ?? '');
      const words = String(args.text ?? '');
      const next = line ? body.replace(`${line}\n`, '') : body.replace(`==${words}==`, words);
      if (next === body) throw new Error('that highlight is no longer in the note');
      bodyOverrides.set(id, next);
      return { ok: true } as T;
    }
    // Notes under review whose day has come — mirrors `fm_app::study::reviews`.
    case 'reviews': {
      const today = String(args.today ?? '');
      const day = (n: ObjectMeta) => String(getProp(n.id, 'review') ?? '').slice(0, 10);
      return notes
        .filter(isNote)
        .filter((n) => day(n).length === 10 && day(n) <= today)
        .sort((a, b) => day(a).localeCompare(day(b)))
        .slice(0, 50) as T;
    }
    case 'conflicts': {
      // A note is in conflict iff its body carries both markers — same rule as the server. The mock
      // has no git, so every conflict it can invent is a marker one; `mockConflicts` is how a test
      // stands in for the kinds that have **no** markers (a delete/modify), which is the case the UI
      // got wrong for a week and which no marker-based mock can ever produce.
      const marked = (s: string) => /^<{7}/m.test(s) && /^>{7}/m.test(s);
      const scanned: ConflictInfo[] = notes
        .filter(isNote)
        .filter((n) => marked(bodyOverrides.get(n.id) ?? n.preview))
        .sort((a, b) => b.updated.localeCompare(a.updated))
        .map((note) => ({
          note,
          path: `notes/${note.id}.md`,
          vault: note.vault,
          code: 'UU',
          what: 'Both sides edited this note; both versions are marked in the text.',
          has_markers: true,
        }));
      return [...mockConflicts, ...scanned] as T;
    }
    case 'resolve_conflict': {
      // The server refuses "edited" while markers remain (`merge::has_conflict_markers`); the mock
      // mirrors that refusal, because a mock that accepts what the backend rejects is how the UI's
      // rejection path stays untested until a user finds it.
      if (args.keep === 'edited') {
        const body = String(bodyOverrides.get(String(args.id ?? '')) ?? '');
        if (/^<{7}/m.test(body) && /^>{7}/m.test(body)) {
          throw new Error(`${args.path}: still has conflict markers`);
        }
      }
      // Resolving drops it off the list, exactly as the server's does (the path stops being
      // unmerged), so a test can assert the surface empties rather than only that a call happened.
      mockConflicts = mockConflicts.filter((c) => c.path !== String(args.path));
      return { resolved: String(args.path) } as T;
    }
    case 'recoverable_vaults':
      return mockRecoverable as T;
    // Mirrors the server's rules closely enough to develop the form against: an empty folder or a
    // new one, never inside the vault, never somewhere another vault is.
    case 'check_move_vault':
    case 'move_vault': {
      const name = String(args.vault ?? '');
      const to = String(args.path ?? '').trim();
      const v = mockVaults.find((x) => x.name === name);
      const problem = !v
        ? `no vault named '${name}'`
        : !to
          ? 'type the folder to move it to'
          : !to.startsWith('/') && !to.startsWith('~')
            ? 'give the whole path, starting with / — or ~ for your home folder'
            : to === v.path
              ? 'it is already there'
              : to.startsWith(v.path + '/')
                ? 'a vault cannot be moved into a folder inside itself'
                : null;
      if (cmd === 'check_move_vault') {
        return (
          problem
            ? { ok: false, problem }
            : { ok: true, problem: null, from: v!.path, to, files: 42, bytes: 3_200_000 }
        ) as T;
      }
      if (problem) throw new Error(problem);
      const from = v!.path;
      v!.path = to;
      return {
        vault: name,
        from,
        to,
        copied: false,
        files: 42,
        bytes: 3_200_000,
        oldRemoved: true,
        note: null,
        vaults: mockVaults,
      } as T;
    }
    case 'forget_vault': {
      // Mirrors the server: unregister, never delete. `notes` is what is being left behind.
      const name = String(args.name);
      if (!name) throw new Error('which vault? forget_vault needs a name');
      const before = mockVaults.length;
      const left = notes.filter((n) => n.vault === name).length;
      mockVaults = mockVaults.filter((v) => v.name !== name);
      if (mockVaults.length === before) throw new Error(`no vault named '${name}'`);
      return {
        forgotten: name,
        path: `/vaults/${name}`,
        notes: left,
        remote: null,
        vaults: mockVaults,
      } as T;
    }
    case 'duplicates':
      return mockDuplicates as T;
    case 'prune_duplicates': {
      // Mirrors the server's refusal: never delete what git does not have.
      if (mockUnrecorded.some((u) => u.vault === String(args.vault) && u.count > 0)) {
        throw new Error(
          'these copies are not in git history yet, and deleting one would be unrecoverable. Record them first',
        );
      }
      const mine = mockDuplicates.filter((f) => f.vault === String(args.vault));
      const removed = mine.reduce((n, f) => n + f.extras.length, 0);
      mockDuplicates = mockDuplicates.filter((f) => f.vault !== String(args.vault));
      return { removed, kept: mine.length } as T;
    }
    case 'unrecorded':
      return mockUnrecorded as T;
    // A card two devices dragged to different columns. One row, so the chip and the panel both have
    // something real to render in the browser mock — and so the shape stays honest: `other` is a
    // list because a field can diverge twice.
    case 'demoted':
      return [
        {
          id: '01JQ0000000000000000000000',
          vault: 'home',
          title: 'Ship the thing',
          field: 'status',
          kept: 'done',
          other: ['doing'],
        },
      ] as T;
    // A note that came back, so the shared panel's other half is visible in `pnpm dev`. Mutable,
    // because both of its terminators have to be expressible: deleting the note again drops the
    // row (the store no longer has it), and acknowledging clears the whole list.
    case 'kept_notes':
      return mockKept.filter((k) => !k.id || notes.some((n) => n.id === k.id)) as T;
    case 'kept_seen':
      mockKept = [];
      return { seen: true } as T;
    // The fixtures carry no blob backlog, so there is nothing to stage. A test that wants the
    // staged-backup offer seeds it with `setAssetBatches`.
    case 'asset_batches':
      return mockAssetBatches as T;
    case 'last_commits':
      return mockVaults.map((v) => ({
        vault: v.name,
        last_commit: mockLastCommits[v.name] ?? null,
        // The mock's vaults are up to date unless a fixture says otherwise: `mockLastSent`
        // and `mockUnsent` are how a test drives the "nothing has reached a backup" chip,
        // and defaulting them to null would make every mock vault look freshly created.
        last_sent: mockLastSent[v.name] ?? mockLastCommits[v.name] ?? null,
        unsent: mockUnsent[v.name] ?? 0,
      })) as T;
    case 'record_unrecorded': {
      const hit = mockUnrecorded.find((u) => u.vault === String(args.vault));
      // **The refusal is reachable here too.** The server can find notes and still be declined by git
      // (a note mid-merge, no identity); reporting that as an empty vault is the bug that hid 147
      // unrecorded notes behind a reassuring message. `Fault.recordRefused` lets a test drive it.
      if (hit && recordRefused) {
        return {
          committed: false,
          notes: hit.count,
          reason:
            'Recorded what could be recorded; 1 note is still mid-merge and left out — git cannot commit a note while both versions are in it. Open Conflicts to settle it.',
        } as T;
      }
      mockUnrecorded = mockUnrecorded.filter((u) => u.vault !== String(args.vault));
      return { committed: !!hit, notes: hit?.count ?? 0, reason: '' } as T;
    }
    case 'templates': {
      // A template is just a note tagged `template`, exactly as the server sees it (a `TagsAll`
      // filter over the plain note set) — no hidden class, most-recently-touched first.
      const list = notes
        .filter(isNote)
        .filter((n) => n.tags.includes('template'))
        .sort((a, b) => b.updated.localeCompare(a.updated));
      return list as T;
    }
    case 'reply': {
      const target = notes.find((n) => n.id === String(args.id));
      if (!target) throw new Error('no such note');
      const body = String(args.body);
      if (!body.trim()) throw new Error('a message needs something in it');
      // Re-root exactly as the server does: replying to a message joins that message's
      // discussion rather than starting one hanging off a note no view can reach.
      const rootRef =
        (isMessage(target) && (target.props.thread_of as string)) || `note:${target.id}`;
      const m = makeNote({ preview: body, vault: target.vault });
      m.props = { thread_of: rootRef, reply_to: `note:${target.id}` };
      if (typeof args.device === 'string' && args.device) m.props.device = args.device;
      notes.unshift(m);
      return m as T;
    }
    case 'proposal_diff': {
      const prop = notes.find((n) => n.id === String(args.id));
      // A GONE proposal note (rejected elsewhere, or a stale list) → nothing to show, not an error —
      // the same tolerance the real backend now has (what a client sees before its list refreshes). A
      // note that exists but is not a proposal is still an error, exactly as on the backend.
      if (!prop)
        return {
          exists: false,
          declined: false,
          files: [],
          patch: '',
          state: 'closed',
          closed_at: null,
          why: null,
          shown_from_history: false,
        } as T;
      if (!isProposal(prop)) throw new Error('not a proposal');
      const declined = prop.props?.declined === 'true';
      const state = proposalState(prop);
      // Closed (merged, declined, or gone) → the branch is gone, but what it did is read from
      // history, as the real backend reads it from git (`vcs::closed_change`, 2026-10-24). The mock
      // has no git: it keeps the text each proposal carried and shows that.
      if (state !== 'open') {
        const did = (prop.props?.proposedBody as string | undefined) || '';
        return {
          exists: false,
          declined,
          files: did ? ['notes/(preview).md'] : [],
          patch: did ? `@@ what it did @@\n+${did}\n` : '',
          state,
          closed_at: closedAt(prop),
          why: (prop.props?.declined_why as string | undefined) ?? null,
          shown_from_history: !!did,
        } as T;
      }
      // The mock has no git, so it returns a stand-in patch (there is no real branch to diff). The
      // real backend diffs `proposal/<id>` against `main`. Shape matches the server's `ProposalDiff`.
      return {
        exists: true,
        declined: false,
        files: ['notes/(preview).md'],
        patch: '@@ preview @@\n+ (the real diff appears against a live backend)\n',
        state: 'open',
        closed_at: null,
        why: null,
        shown_from_history: false,
      } as T;
    }
    case 'accept_proposal': {
      // No git in the mock, so "merging the branch" is modelled by marking the proposal accepted: its
      // note stays (immortal), but its branch is now gone, so `proposal_diff` reports it done. The real
      // backend merges `proposal/<id>` into main and deletes the branch.
      const prop = notes.find((n) => n.id === String(args.id) && isProposal(n));
      if (!prop) return { outcome: 'already_gone' } as T;
      // **A declined proposal is refused here too** (2026-09-04). `proposal_content` and
      // `proposal_for` in this file already check `declined`; this arm did not, matching a real
      // gap in `commands::accept_proposal` that let a peer's rejected text merge into `main`. Both
      // were fixed together on purpose: a mock that accepts what the backend refuses lets a UI test
      // go green for the wrong reason, which is the drift `mock.ts`'s own header warns about.
      if (prop.props?.declined === 'true') return { outcome: 'already_gone' } as T;
      acceptedProposals.add(prop.id);
      if (!prop.props?.accepted) prop.props = { ...prop.props, accepted: new Date().toISOString() };
      return { outcome: 'merged' } as T;
    }
    case 'proposal_shown': {
      const pr = notes.find((n) => n.id === String(args.id) && isProposal(n));
      if (!pr) throw new Error('not a proposal');
      // First sighting only — re-stamping would erase how long the reviewer actually took.
      if (!pr.props?.shown) {
        pr.props = { ...pr.props, shown: new Date().toISOString() };
      }
      return undefined as T;
    }
    case 'reject_proposal': {
      // Reject drops the branch but KEEPS the proposal note as a declined record (a proposal is
      // immortal, like a merged one). The mock marks it `declined`; the real backend also deletes the
      // `proposal/<id>` branch. main is untouched either way.
      const p = notes.find((n) => n.id === String(args.id) && isProposal(n));
      if (!p) throw new Error('not a currently-open proposal');
      p.props = { ...p.props, declined: 'true', declined_at: new Date().toISOString() };
      const rw = String(args.why ?? '').trim();
      if (rw) p.props = { ...p.props, declined_why: rw };
      return undefined as T;
    }
    case 'create_proposal': {
      const target = notes.find((n) => n.id === String(args.id));
      if (!target) throw new Error('no such note');
      // Living-PR (mirrors the real upsert): refine the note's existing OPEN proposal instead of
      // stacking a new one. The mock has no git, so it records the proposal *note*; the real backend
      // also builds/revises the `proposal/<id>` branch and enforces the vault's size guardrails.
      const existing = notes.find(
        (n) =>
          isProposal(n) &&
          n.props?.targets === target.id &&
          !acceptedProposals.has(n.id) &&
          n.props?.declined !== 'true',
      );
      if (existing) {
        // Refine: update the stored proposed body (the real backend revises the branch).
        const w = String(args.why ?? '').trim();
        const kd = String(args.kind ?? '').trim();
        existing.props = {
          ...existing.props,
          proposedBody: String(args.body ?? ''),
          ...(w ? { why: w } : {}),
          ...(kd ? { kind: kd } : {}),
        };
        return existing as T;
      }
      const title = target.title ?? 'note';
      const p = makeNote({
        preview: `Proposed change to ${title}`,
        title: `Proposal: ${title}`,
        vault: target.vault,
      });
      p.props = {
        proposes: `branch:proposal/${p.id}`,
        targets: target.id,
        proposedBody: String(args.body ?? ''),
      };
      notes.unshift(p);
      return p as T;
    }
    case 'proposal_content': {
      // The proposed note (host + title + body) — the mock stores the proposed body on the note; the
      // real backend reads it off the `proposal/<id>` branch.
      const prop = notes.find((n) => n.id === String(args.id) && isProposal(n));
      if (!prop || acceptedProposals.has(prop.id) || prop.props?.declined === 'true')
        return null as T;
      const host = prop.props?.targets ?? '';
      const target = notes.find((n) => n.id === host);
      return { host, title: target?.title ?? 'note', body: prop.props?.proposedBody ?? '' } as T;
    }
    case 'proposal_for': {
      // The note's current open proposal (its PR), or null.
      const host = String(args.id);
      const p = notes.find(
        (n) =>
          isProposal(n) &&
          n.props?.targets === host &&
          !acceptedProposals.has(n.id) &&
          n.props?.declined !== 'true',
      );
      return (p ? p.id : null) as T;
    }
    // Every root any message points at, with its count — one pass, mirroring `thread_roots`. The
    // self-message of a first-class discussion is not a reply, so it registers the root at zero.
    case 'thread_roots': {
      const counts = new Map<string, number>();
      for (const n of notes) {
        const ref = typeof n.props?.thread_of === 'string' ? n.props.thread_of : '';
        const root = ref.startsWith('note:') ? ref.slice('note:'.length) : '';
        if (!root) continue;
        counts.set(root, (counts.get(root) ?? 0) + (n.id === root ? 0 : 1));
      }
      return [...counts].map(([id, count]) => ({ id, count })) as T;
    }
    case 'thread': {
      const rootId = String(args.id);
      const ref = `note:${rootId}`;
      // Sorted by **id**, not by `created`. On the server those are the same order, because a
      // ULID is time-sortable and that is exactly why messages are ULID-named. Here they are
      // not: `makeNote` back-dates each fixture note so the seeded list looks like a timeline,
      // which would read a thread backwards. Sorting by id reproduces the server's semantics
      // rather than the shape of its code.
      const messages = notes
        // Exclude the root itself: a first-class discussion is self-anchored, so it would
        // otherwise appear as the first message in its own thread (mirrors the server).
        .filter((n) => n.props?.thread_of === ref && n.id !== rootId)
        .sort((a, b) => a.id.localeCompare(b.id));
      const at = new Map(messages.map((m, i) => [m.id, i]));
      return {
        root: notes.find((n) => n.id === rootId) ?? null,
        count: messages.length,
        messages: messages.map((m) => {
          // Depth by walking parents, cycle-guarded and capped — the same shape as the
          // server, so the mock cannot make an indent the real backend would not produce.
          let depth = 0;
          const seen = new Set<string>();
          let cur = m;
          for (;;) {
            const parent = String(cur.props?.reply_to ?? '').replace('note:', '');
            const i = at.get(parent);
            if (i === undefined || seen.has(cur.id) || depth >= 4) break;
            seen.add(cur.id);
            depth += 1;
            cur = messages[i];
          }
          return {
            ...m,
            // A message's body IS its text — short, and written straight into the preview.
            body: bodyOverrides.get(m.id) ?? m.preview,
            reply_to: String(m.props?.reply_to ?? '').replace('note:', '') || null,
            depth,
          };
        }),
      } as T;
    }
    // Derived from git on the server; here, simply the oldest notes, so the panel has data.
    case 'stale': {
      return notes
        .filter(isNote)
        .slice()
        .sort((a, b) => a.updated.localeCompare(b.updated))
        .slice(0, 5) as T;
    }
    case 'update_body': {
      const id = String(args.id);
      const body = String(args.body);
      const base = String(args.base ?? '');
      const n = notes.find((x) => x.id === id);
      // Mirror the real guard, so the mock cannot quietly accept a write the server would
      // refuse — that divergence is exactly what `known-issues.md` warns the mock does.
      // Compared against the *current* body's version, as the server does.
      const current = noteDetail(id);
      if (n && base && current && mockVersion(current.body) !== base) {
        throw new Error('this note changed on disk since you opened it — reload before saving');
      }
      bodyOverrides.set(id, body);
      if (n) {
        n.updated = new Date().toISOString();
        // Mirror the real backend: a plain note's card preview is derived from its
        // body (first non-empty line, minus a leading Markdown heading marker). A
        // board's body is scene JSON — never surface that, it keeps its title.
        if (n.props.view !== 'board') {
          const firstLine =
            body
              .split('\n')
              .map((l) => l.trim())
              .find((l) => l) ?? '';
          n.preview = firstLine.replace(/^#+\s+/, '') || n.preview;
        }
      }
      return mockVersion(body) as T;
    }
    // The "file" is opaque to the UI; the mock keeps a JSON copy of the note and its body, and lists
    // it under Recently deleted as git would after the next save.
    case 'delete': {
      const id = String(args.id);
      const i = notes.findIndex((x) => x.id === id);
      if (i < 0) throw new Error(`no such note: ${id}`);
      const [gone] = notes.splice(i, 1);
      const file = JSON.stringify({ meta: gone, body: bodyOverrides.get(id) ?? null });
      // Named like the server's `deleted_title`: the title, else the first line without its `#`.
      const firstLine = (bodyOverrides.get(id) ?? '')
        .split('\n')
        .map((l) => l.trim().replace(/^#+\s*/, ''))
        .find(Boolean);
      bodyOverrides.delete(id);
      mockDeleted.unshift({
        id,
        vault: gone.vault,
        title: gone.title ?? firstLine ?? '(untitled note)',
        file,
      });
      return { id, vault: gone.vault, file } as T;
    }
    // Mirrors `Object::is_blank`: no text, no title, no property. Gone already answers false.
    case 'discard_if_blank': {
      const id = String(args.id);
      const i = notes.findIndex((x) => x.id === id);
      const n = notes[i];
      const blank =
        !!n &&
        n.type === 'note' &&
        !noteDetail(id)?.body.trim() &&
        !n.title?.trim() &&
        !n.status &&
        !n.due &&
        !n.start &&
        !n.hard &&
        !n.tags.length &&
        !n.assets.length &&
        !Object.keys(n.props ?? {}).length;
      if (blank) {
        notes.splice(i, 1);
        bodyOverrides.delete(id);
      }
      return { discarded: blank } as T;
    }
    case 'put_back_tutorials':
      // The stand-in has no shipped tutorials to write; it answers that none were missing.
      return [] as T;

    case 'restore_note':
    case 'restore_deleted': {
      const file =
        cmd === 'restore_note'
          ? String(args.file)
          : (mockDeleted.find((d) => d.id === String(args.id))?.file ??
            (() => {
              throw new Error('that note is no longer in the recent history');
            })());
      const { meta, body } = JSON.parse(file) as { meta: ObjectMeta; body: string | null };
      if (notes.some((n) => n.id === meta.id))
        throw new Error('that note is already back — it exists in your notes');
      notes.unshift(meta);
      if (body !== null) bodyOverrides.set(meta.id, body);
      return meta as T;
    }
    case 'deleted_notes':
      return mockDeleted
        .filter((d) => !notes.some((n) => n.id === d.id))
        .map((d) => ({
          id: d.id,
          vault: d.vault,
          title: d.title,
          author: 'You',
          time: new Date().toISOString(),
        })) as T;
    case 'copy_note': {
      const src = notes.find((x) => x.id === String(args.id));
      if (!src) throw new Error('note not found');
      const target = mockVault(args.vault).name;
      if (src.vault === target) throw new Error(`note is already in vault '${target}'`);
      const withAssets = Boolean(args.with_assets);
      // Mock provenance: the raw source id is a fine match key here (the real backend hashes it).
      const token = src.id;
      // Override, don't duplicate: drop any prior copy of this source in the target.
      let replaced = 0;
      for (let i = notes.length - 1; i >= 0; i--) {
        if (notes[i].vault === target && notes[i].props.copy_of === token) {
          notes.splice(i, 1);
          replaced++;
        }
      }
      // A copy is a new note (fresh id from makeNote) in the target vault; drop the source id.
      const { id: _drop, ...rest } = src;
      const copy = makeNote({ ...rest, vault: target });
      copy.assets = withAssets ? [...src.assets] : []; // prose-only strips attachments
      copy.props = { ...copy.props, copy_of: token };
      notes.unshift(copy);
      const new_blobs = withAssets ? src.assets.map((a) => a.replace(/^sha256:/, '')) : [];
      return { meta: copy, new_blobs, replaced } as T;
    }
    case 'copy_status': {
      const src = notes.find((x) => x.id === String(args.id));
      const target = mockVault(args.vault).name;
      return notes.some((n) => n.vault === target && n.props.copy_of === src?.id) as T;
    }
    case 'uncopy_note': {
      const i = notes.findIndex((x) => x.id === String(args.id));
      if (i >= 0) notes.splice(i, 1);
      return undefined as T;
    }
    case 'search': {
      const q = String(args.query ?? '')
        .trim()
        .toLowerCase();
      if (!q) return [] as T;
      return notes
        .filter((n) =>
          [n.preview, n.title ?? '', n.tags.join(' ')].join(' ').toLowerCase().includes(q),
        )
        .sort((a, b) => b.updated.localeCompare(a.updated)) as T;
    }
    case 'recent': {
      // **`excerpt` is filled here and nowhere else**, mirroring `commands::recent` — the feed is
      // the only surface that reads past the first line. The mock has no bodies, so it echoes the
      // preview; what the mirror has to preserve is *which command carries the field*, because a
      // renderer that finds it on a board card would be reading a payload the server never sends.
      const recent: ObjectMeta[] = notes
        .filter(isNote)
        .sort((a, b) => b.created.localeCompare(a.created))
        .map((n) => ({ ...n, excerpt: n.preview }));
      return recent as T;
    }
    // The Collaboration surface's feed: proposals only — the complement of the exclusion above,
    // newest-first, exactly what `commands::proposals` returns.
    case 'proposals': {
      const list: ObjectMeta[] = notes
        .filter(isProposal)
        .sort((a, b) => b.created.localeCompare(a.created));
      return list as T;
    }
    // Fake git authorship for dev/tests: attribute each note to one of two people, newest-first,
    // so the "edited by" labels, the activity stream, and the contributor filter all have data.
    case 'activity': {
      const people = ['Ada Lovelace', 'Ravi Kumar'];
      // Messages are excluded here too. The server does it by hand because `activity` is a
      // `git log` read-model with no filter to hang a predicate on; the mock mirrors that
      // rather than the shape of the code.
      return notes
        .filter(isNote)
        .map((n, i) => ({
          id: n.id,
          title: n.title ?? n.preview,
          type: n.type,
          vault: n.vault,
          author: people[i % people.length],
          email: `${people[i % people.length].split(' ')[0].toLowerCase()}@example.com`,
          time: n.updated,
        }))
        .sort((a, b) => b.time.localeCompare(a.time)) as T;
    }
    case 'ingest': {
      // No vault in the browser/test: synthesize an asset note so the editor can
      // insert a reference.
      const name = String(args.name ?? 'asset');
      // The asset joins the audience of the note it was dropped on — same rule the real
      // backend follows, mirrored so `pnpm dev` can't show a flow the backend refuses.
      const vault = mockVault(args.vault).name;
      // **Address the bytes when there are bytes.** The phone hands them over (base64 through
      // `fm_ingest`, decoded by the harness); the browser dev path has none and keeps the old
      // name-derived hash so `pnpm dev` still "dedups" a re-added file. The difference is the
      // point: with a byte hash, a photo that arrives truncated or empty gets a *different*
      // reference and a test can see it.
      const bytes = args.bytes as Uint8Array | undefined;
      const hash = bytes ? fakeHashBytes(bytes) : fakeHash(name);
      if (bytes) blobs.set(`sha256:${hash}`, bytes.length);
      const audio = AUDIO_MIME[name.split('.').pop()?.toLowerCase() ?? ''];
      const n = makeNote({
        preview: name,
        type: 'asset',
        title: name,
        assets: [`sha256:${hash}`],
        props: audio ? { mime: audio, ...(mockAudioTags.get(name) ?? {}) } : {},
        vault,
      });
      notes.unshift(n);
      return n as T;
    }
    // **The chunked upload path** — `ingest_chunk` → `ingest_finish`, with `ingest_cancel` to
    // abandon one. Added 2026-09-05: these three arms shipped on 2026-09-04 with **no mock at
    // all**, so the path built to lift the phone's size limit was unreachable under `pnpm dev`
    // and invisible to every `mock.ts`-backed test. The phone exercises them through
    // `harness.ts`'s bridge instead, which is why nobody noticed — a second route hid the hole
    // in the first. `ci/checks.sh` now fails on any arm with no case here.
    case 'ingest_chunk': {
      // The running total is the caller's progress bar *and* its correctness check: a frontend
      // that has sent more than the file weighs knows something is wrong before the finish.
      const session = String(args.session ?? '');
      const sent = (args.bytes as Uint8Array | undefined)?.length ?? 0;
      const received = (mockChunkSessions.get(session) ?? 0) + sent;
      mockChunkSessions.set(session, received);
      return { session, received } as T;
    }
    case 'ingest_finish': {
      // The same note `ingest` writes, because the only real difference between the two paths is
      // how the bytes arrived. Addressed by the session's byte count so a truncated upload gets a
      // *different* reference — the property the `ingest` case above is careful about.
      const name = String(args.name ?? 'asset');
      const vault = mockVault(args.vault).name;
      const session = String(args.session ?? '');
      const received = mockChunkSessions.get(session) ?? 0;
      mockChunkSessions.delete(session);
      const hash = fakeHash(`${name}:${received}`);
      blobs.set(`sha256:${hash}`, received);
      const n = makeNote({
        preview: name,
        type: 'asset',
        title: name,
        assets: [`sha256:${hash}`],
        vault,
      });
      notes.unshift(n);
      return n as T;
    }
    case 'ingest_cancel':
      // Reclaims the bytes. Not required for correctness — the real backend's boot sweep gets an
      // abandoned session by age — and offered anyway, because a "cancel" that leaves a gigabyte
      // on a phone until tomorrow is not a cancel.
      mockChunkSessions.delete(String(args.session ?? ''));
      return undefined as T;
    // No vault in the browser/test: assets can't be resolved (callers fall back
    // to the missing placeholder), and durability commands are inert no-ops.
    case 'resolve_asset':
      return null as T;
    case 'asset_status': {
      // Honest for anything this mock was actually given bytes for; `false` for the fixture
      // notes' placeholder references, which is what makes the "no bytes in vault" path
      // reachable in `pnpm dev` and in the render tests.
      const ref = String(args.reference ?? '');
      const has = blobs.has(ref);
      const status: AssetStatus = {
        has_blob: has,
        has_thumb: false,
        mime: has ? 'image/jpeg' : null,
      };
      return status as T;
    }
    case 'open_external':
      return undefined as T;
    // The browser's add-on asks these (`fm_app::source`); the app itself never does.
    case 'page_notes':
      return [] as T;
    case 'actions':
      return [
        {
          key: 'put',
          label: 'Bring into a note',
          takes: '',
          makes: '',
          runs: 'server',
          agent: 'off',
        },
      ] as T;
    // As the server's (`actions.rs`): into a note at its end, or a new note on a shelf.
    case 'put': {
      const to = (args.to ?? {}) as { note?: string; new?: { title?: string; shelf?: string } };
      const md = String(args.md ?? '').trim();
      if (!md) throw new Error('nothing to put');
      if (to.note) {
        const cur = noteDetail(to.note);
        if (!cur) throw new Error('not found');
        const body = cur.body.trim() ? `${cur.body.trimEnd()}\n\n${md}\n` : `${md}\n`;
        await handle('update_body', { id: to.note, body, base: String(args.base ?? '') });
        return { id: to.note } as T;
      }
      if (to.new) {
        const [made] = (await handle('create_notes', {
          notes: [
            {
              title: to.new.title ?? '',
              body: `${md}\n`,
              tags: to.new.shelf ? [`shelf:${to.new.shelf}`] : [],
              props: {},
            },
          ],
        })) as { id: string }[];
        return made as T;
      }
      throw new Error('put: say where');
    }
    case 'kinds':
      return [] as T;
    // The shipped sections, as the server reads them (`sections.json` is their JSON, kept equal by a
    // Rust test), and their counts over the mock's notes, by the same rules for the ones a test needs.
    case 'sections':
      return structuredClone(sectionsJson) as T;
    // The journal (Home, 2026-11-23): days tagged `journal`, newest first, from a day back.
    case 'journal':
      return notes
        .filter(
          (n) =>
            n.tags.includes('journal') &&
            /^\d{4}-\d{2}-\d{2}$/.test(n.title ?? '') &&
            (n.title ?? '') <= String(args.on_or_before ?? '9999'),
        )
        .sort((a, b) => (b.title ?? '').localeCompare(a.title ?? ''))
        .slice(0, Number(args.limit ?? 14)) as T;
    case 'tagged':
      return notes
        .filter((n) => n.tags.includes(String(args.tag)))
        .sort((a, b) => b.updated.localeCompare(a.updated))
        .slice(0, Number(args.limit ?? 50)) as T;
    case 'section_notes': {
      const key = String(args.key ?? '');
      return notes
        .filter((n) => mockInSection(key, n))
        .sort((a, b) => b.updated.localeCompare(a.updated))
        .slice(0, Number(args.limit ?? 500)) as T;
    }
    // ⋯ → History and Export: versions a test sets (`setHistory`), and the note's file.
    case 'note_history':
      return (mockHistory.get(String(args.id)) ?? []).map(({ body: _b, ...v }) => v) as T;
    case 'note_version': {
      const v = (mockHistory.get(String(args.id)) ?? []).find((x) => x.commit === args.commit);
      return { text: v ? `---\n---\n${v.body}` : null, body: v ? v.body : null } as T;
    }
    case 'note_file': {
      const n = notes.find((x) => x.id === args.id);
      if (!n) throw new Error('no such note');
      return {
        text: `---\ntitle: ${n.title ?? ''}\n---\n${noteDetail(n.id)?.body ?? ''}`,
        title: n.title,
      } as T;
    }
    case 'section_summary':
      return (sectionsJson as { key: string }[]).map((sec) => {
        const hidden = (args.hidden as string[] | undefined) ?? [];
        const mine = notes.filter((n) => mockInSection(sec.key, n) && !hidden.includes(n.vault));
        const latest = [...mine].sort((a, b) => b.updated.localeCompare(a.updated))[0] ?? null;
        const days = Math.min(400, Math.max(1, Number(args.days ?? 35)));
        const since = new Date(Date.now() - days * 86_400_000).toISOString();
        const recent = mine
          .map((n) => n.created)
          .filter((c) => c >= since)
          .sort((a, b) => b.localeCompare(a));
        return { key: sec.key, count: mine.length, latest, recent };
      }) as T;
    // The vault list the mock models. Two, so the sidebar's vault chips and filter are
    // exercised (they only render above one). The first-run state — an empty list — is
    // reached for real, not here: `pnpm dev` should give you a working app.
    case 'list_vaults': {
      const vaults: VaultInfo[] = mockVaults.map((v, i) => ({
        ...v,
        default: i === 0,
        // The same state `set_restic_repo` writes and `backup_status` reads — the mock must not
        // have a split the backend does not (`mock.contract.test.ts`).
        restic_repo: mockRestic[v.name] ?? null,
      }));
      return vaults as T;
    }
    case 'set_supervision': {
      // Two independent answers: an omitted one keeps its current value, so a UI can offer them as
      // separate switches without either implying the other.
      const v = mockVaults.find((x) => x.name === String(args.vault)) ?? mockVaults[0];
      v.supervision = {
        collect: typeof args.collect === 'boolean' ? args.collect : v.supervision.collect,
        publish: typeof args.publish === 'boolean' ? args.publish : v.supervision.publish,
      };
      return mockVaults.map((x, i) => ({ ...x, default: i === 0 })) as T;
    }
    case 'set_git_assets_max': {
      const target = String(args.vault ?? '');
      const v = mockVaults.find((x) => x.name === target) ?? mockVaults[0];
      v.git_assets_max = parseSize(String(args.max ?? ''));
      const vaults: VaultInfo[] = mockVaults.map((x, i) => ({
        ...x,
        default: i === 0,
        restic_repo: mockRestic[x.name] ?? null,
      }));
      return vaults as T;
    }
    case 'storage_unused':
    case 'storage_remove':
    case 'storage_restore': {
      // As `storage.rs`: a file is used when a note other than its own attachment entry names it.
      const vault = String(args.vault ?? '');
      const blobs = (mockBlobs[vault] ??= []);
      const held = (mockHeld[vault] ??= []);
      if (cmd === 'storage_restore') {
        const want = new Set((args.hashes as string[]) ?? []);
        const back = held.filter((h) => want.has(h.hash));
        mockHeld[vault] = held.filter((h) => !want.has(h.hash));
        blobs.push(...back.map(({ hash, size, kind }) => ({ hash, size, kind })));
        return { files: back.length } as T;
      }
      const text = (n: ObjectMeta) =>
        JSON.stringify(n.props) + (noteDetail(n.id)?.body ?? '') + n.assets.join(' ');
      const inVault = notes.filter((n) => n.vault === vault);
      const users = inVault
        .filter((n) => n.type !== 'asset')
        .map(text)
        .join('\n');
      const report = { nothing: [] as unknown[], attachment_only: [] as unknown[] };
      for (const b of blobs) {
        if (users.includes(b.hash)) continue;
        const entries = inVault.filter(
          (n) => n.type === 'asset' && n.assets.some((a) => a.includes(b.hash)),
        );
        const u = { ...b, name: entries[0]?.title ?? '', entries: entries.map((e) => e.id) };
        (entries.length ? report.attachment_only : report.nothing).push(u);
      }
      if (cmd === 'storage_unused') return { ...report, held } as T;
      const want = new Set((args.hashes as string[]) ?? []);
      const out = [...report.nothing, ...report.attachment_only] as {
        hash: string;
        size: number;
        kind: string;
        entries: string[];
      }[];
      let files = 0;
      let bytes = 0;
      for (const u of out.filter((x) => want.has(x.hash))) {
        mockBlobs[vault] = mockBlobs[vault].filter((b) => b.hash !== u.hash);
        held.push({ hash: u.hash, size: u.size, kind: u.kind, at: Math.floor(Date.now() / 1000) });
        for (const id of u.entries) await handle('delete', { id });
        files++;
        bytes += u.size;
      }
      return { files, bytes } as T;
    }
    case 'set_git_media': {
      const target = String(args.vault ?? '');
      const v = mockVaults.find((x) => x.name === target) ?? mockVaults[0];
      v.git_sound = args.sound === true;
      v.git_video = args.video === true;
      return mockVaults.map((x, i) => ({
        ...x,
        default: i === 0,
        restic_repo: mockRestic[x.name] ?? null,
      })) as T;
    }
    case 'check_path': {
      // Mirrors the real policy closely enough to develop the form against, and no
      // further: the server owns `ok`, and this file must never become a second opinion.
      const name = String(args.name ?? '');
      const path = String(args.path ?? '');
      const name_ok = name.trim().length > 0;
      const name_taken = mockVaults.some((v) => v.name === name);
      const path_taken = mockVaults.some((v) => v.path === path);
      const check: PathCheck = {
        path,
        exists: false,
        empty: false,
        notes: 0,
        not_a_directory: false,
        parent_missing: false,
        writable: true,
        git_repo: false,
        name_ok,
        name_taken,
        path_taken,
        overlaps: null,
        config_writable: true,
        ok: name_ok && !name_taken && !path_taken && path.trim().length > 0,
      };
      return check satisfies PathCheck as T;
    }
    case 'check_import': {
      // Same rule as `check_path` above: mirrors the real policy closely enough to develop the
      // form against, and no further. The server owns `ok`; this must never become a second
      // opinion. A path containing "logseq" or "obsidian" stands in for detection.
      const source = String(args.source ?? '');
      const vault = String(args.vault ?? '');
      const format = /logseq/i.test(source)
        ? 'logseq'
        : /obsidian/i.test(source)
          ? 'obsidian'
          : null;
      const destination_ok = vault ? mockVaults.some((v) => v.name === vault) : true;
      const problem = !source.trim()
        ? 'there is no folder at that path'
        : !format
          ? 'that folder does not look like a Logseq graph or an Obsidian vault'
          : !destination_ok
            ? `no vault named '${vault}'`
            : null;
      const check: ImportCheck = {
        format,
        label: format === 'logseq' ? 'Logseq' : format === 'obsidian' ? 'Obsidian' : null,
        pages: format ? 12 : 0,
        journals: format === 'logseq' ? 4 : 0,
        attachments: format ? 3 : 0,
        attachmentBytes: format ? 2_400_000 : 0,
        leftBehind: format === 'obsidian' ? [{ kind: 'canvas', count: 1 }] : [],
        problem,
        ok: problem === null,
        kinds: format
          ? [
              { kind: 'bag', count: 2, bytes: 1_900_000 },
              { kind: 'png', count: 1, bytes: 500_000 },
            ]
          : [],
        drawings: format === 'logseq' ? 1 : 0,
        // A path with "again" in it stands in for a graph imported before.
        previous:
          format && /again/i.test(source) && mockVaults.length
            ? [{ vault: mockVaults[0].name, pages: 16, of: 16 }]
            : [],
      };
      return check satisfies ImportCheck as T;
    }
    case 'fit_preview':
    case 'import_fit': {
      // Stands in for `crates/fm-app/src/watch.rs` closely enough to develop the panel against: a
      // path with "watch" in it holds two runs and a strength session, one with "broken" adds a
      // damaged file. The server owns every verdict; this must never become a second opinion.
      const path = String(args.path ?? '');
      const watch = /watch/i.test(path);
      const writing = cmd === 'import_fit';
      const again = writing && mockFitImported.has(path);
      const report: FitReport = {
        files: watch ? (/broken/i.test(path) ? 4 : 3) : 0,
        activities: watch && !again ? 3 : 0,
        sets: watch && !again ? 6 : 0,
        known: again ? 3 : 0,
        otherVersions: [],
        merges: [],
        refused: /broken/i.test(path)
          ? [
              {
                file: 'broken.fit',
                reason:
                  'its checksum does not match its contents. Delete this file in the folder and export the activity again, or copy it from the watch over USB.',
              },
            ]
          : [],
        notActivities: [],
        items:
          watch && !again
            ? [
                {
                  file: 'run-1.fit',
                  title: 'Running',
                  day: '2026-03-14',
                  minutes: 32,
                  distanceM: 6000,
                  sets: 0,
                },
                {
                  file: 'run-2.fit',
                  title: 'Running',
                  day: '2026-03-16',
                  minutes: 45,
                  distanceM: 8200,
                  sets: 0,
                },
                {
                  file: 'gym.fit',
                  title: 'Strength training',
                  day: '2026-03-17',
                  minutes: 40,
                  sets: 6,
                },
              ]
            : [],
        problem: !path.trim()
          ? 'Type the folder the watch files are in.'
          : watch
            ? null
            : `There are no .fit files in ${path}.`,
        ok: watch && !again,
        written: writing && watch && !again ? 9 : 0,
        recorded: writing && watch && !again,
        warnings: [],
        vault: String(args.vault ?? '') || (mockVaults[0]?.name ?? 'notes'),
      };
      if (writing && watch) mockFitImported.add(path);
      if (writing && report.problem) throw new Error(report.problem);
      return report satisfies FitReport as T;
    }
    case 'import_fit_files': {
      // The phone's route (`dispatch.rs`): files the share menu or the granted folder gave. A name
      // ending `.fit` is one run, imported once; anything else is refused, as the decoder would.
      const files = (args.files ?? []) as { name: string }[];
      const fresh = files.filter((f) => /\.fit$/i.test(f.name) && !mockFitImported.has(f.name));
      const known = files.filter((f) => mockFitImported.has(f.name)).length;
      for (const f of fresh) mockFitImported.add(f.name);
      return {
        files: files.length,
        activities: fresh.length,
        sets: 0,
        known,
        otherVersions: [],
        merges: [],
        refused: files
          .filter((f) => !/\.fit$/i.test(f.name))
          .map((f) => ({ file: f.name, reason: 'it is not a FIT file (no .FIT signature).' })),
        notActivities: [],
        items: fresh.map((f) => ({
          file: f.name,
          title: 'Running',
          day: '2026-03-14',
          minutes: 30,
          distanceM: 5000,
          sets: 0,
        })),
        problem: null,
        ok: fresh.length > 0,
        written: fresh.length,
        recorded: fresh.length > 0,
        warnings: [],
        vault: String(args.vault ?? '') || (mockVaults[0]?.name ?? 'notes'),
      } satisfies FitReport as T;
    }
    case 'workout_fit': {
      // Stands in for `workout.rs`: a note whose body has a number is timed, one without is open.
      const n = notes.find((x) => x.id === args.id);
      if (!n || !n.props.planned)
        throw new Error('Only a planned training session can be saved as a workout for a watch.');
      const body = bodyOverrides.get(n.id) ?? '';
      const open = !/\d/.test(body) && typeof n.props.minutes !== 'number';
      return {
        name: `${String(n.start ?? '').slice(0, 10)}-workout.fit`,
        data: btoa('\x0e\x10mock.FIT'),
        steps: Math.max(1, body.split('\n').filter((l) => l.startsWith('- ')).length),
        open,
        notes: open
          ? [
              'No step has a time, distance or count yet, so each lasts until you press the lap key.',
            ]
          : [],
      } satisfies WorkoutFile as T;
    }
    case 'run_import': {
      const report: ImportReport = {
        format: /obsidian/i.test(String(args.source ?? '')) ? 'obsidian' : 'logseq',
        notes: 16,
        stubs: args.stubs ? 2 : 0,
        alreadyImported: 0,
        attachments: 3,
        deduped: 0,
        links: 21,
        dangling: 2,
        danglingNames: ['Someday', 'Reading List'],
        blocks: 4,
        blocksUnresolved: 0,
        renamedProperties: 1,
        leftBehind: [],
        warnings: [],
        recorded: true,
        vault: String(args.vault || args.name || 'notes'),
        leftOut: Array.isArray(args.skipKinds) ? args.skipKinds.length : 0,
        leftOutNames: Array.isArray(args.skipKinds) ? ['run_1.bag'] : [],
        tagsFromLinks: 2,
        drawings: 1,
        replaced: args.replace ? 15 : 0,
        keptEdited: args.replace ? 1 : 0,
        keptEditedNames: args.replace ? ['Reading notes'] : [],
      };
      return report satisfies ImportReport as T;
    }
    case 'config': {
      // Shaped like the real thing, including the awkward parts — a null vault_list and an
      // unwritable one are exactly the states the panel must render honestly, and a mock that
      // only ever returns the happy case is how those go untested.
      //
      // **`satisfies Config`, not a bare `as T`** (2026-09-07). This arm carried the drift the
      // repo had already recorded: it hardcoded `repo: null` and `restic_password_set: false`
      // while `set_restic_repo`/`set_restic_password` wrote to `mockRestic`/`mockResticPassword`
      // and `backup_status` read them — so under `pnpm dev` you could save a repository in the
      // backup panel and have Settings go on reporting none. A bare cast is what let two arms of
      // one mock disagree about one fact without `tsc` noticing. `backup_status` below already
      // states this rule for itself; `config` now keeps it.
      const conf: Config = {
        // `dev` is what a local build genuinely reports (`option_env!("FM_VERSION")` unset), so
        // the mock says the same rather than inventing a release number that never existed.
        version: 'dev',
        vault_list: '~/.config/formicaria/vaults.json',
        vault_list_writable: true,
        env: [{ name: 'FM_VAULT', value: 'vault' }],
        git: true,
        // Installed but not unlocked — the state that exercises the distinction between the
        // three restic questions rather than collapsing them into one happy case.
        restic_installed: true,
        restic_password_set: mockResticPassword,
        // **Starts false on purpose.** The dev loop should show the not-available wording by
        // default, because that is the state a released machine is most often in and the one that
        // used to be invisible. A happy-path mock is how the silence lasted this long. But
        // `restic_password_set` is now the live value rather than a constant: "false until
        // somebody sets one" is the default, not the whole answer.
        pdf_text: false,
        // **Derived from the platform, because the backend cannot produce any other combination.**
        // `vault_root()` is `Some` exactly where the shell sets `FM_VAULT_ROOT`, i.e. on a phone —
        // so a mock that let a test be `platform: 'android'` with `vault_root: null` would let it
        // assert against a state that cannot exist. It did, once, and the test that caught nothing
        // looked like a failing feature.
        vault_root:
          mockPlatform === 'ios' || mockPlatform === 'android'
            ? '/data/app/dev.formicaria.notes/vaults'
            : null,
        platform: mockPlatform,
        ca_bundle: null, // the desktop shape: the system store is used, none is built
      };
      return conf as T;
    }
    case 'create_vault': {
      mockVaults.push({
        name: String(args.name ?? ''),
        path: String(args.path ?? ''),
        // A new or acquired vault has no opinion yet, which means notes only — the real default.
        git_assets_max: null,
        // Collect locally, publish nothing: publication cannot be recalled, so it is never assumed.
        supervision: { collect: true, publish: false },
        // A cloned vault has no snapshot repo yet — the backup panel is where one is set.
        restic_repo: null,
        // A freshly created vault has no remote, so nothing to label it with — it keeps its name.
        label: null,
        // Nor a committer: git has not been told who you are, which is what the welcome screen asks.
        identity: null,
      });
      const created: VaultInfo[] = mockVaults.map((v, i) => ({ ...v, default: i === 0 }));
      return created as T;
    }
    case 'probe_remote': {
      // Shaped like the real thing, including the states the form must render honestly. The
      // mock models a desktop with a plaintext helper — which is a real and common setup, and
      // the one whose advice is easiest to get wrong.
      const url = String(args.url ?? '');
      const state = !url.trim()
        ? 'unreachable'
        : url.includes('private')
          ? 'needs_auth'
          : url.includes('nope')
            ? 'unreachable'
            : 'reachable';
      return {
        state,
        detail:
          state === 'reachable'
            ? 'This repo answered — you can clone it.'
            : state === 'needs_auth'
              ? 'This repo needs credentials.'
              : url.trim()
                ? `fatal: repository '${url}' not found`
                : '',
        helper: 'store',
        helper_is_plaintext: true,
      } as T;
    }
    case 'git_auth':
      return {
        storage: 'system',
        have_credential: false,
        helper: { configured: 'store', plaintext: true, better: 'libsecret' },
      } as T;
    case 'set_git_credential': {
      if (!String(args.token ?? '').trim()) throw new Error('paste a token');
      return {
        storage: 'system',
        have_credential: true,
        helper: { configured: 'store', plaintext: true, better: 'libsecret' },
      } as T;
    }
    case 'clear_git_credential':
      return {
        storage: 'system',
        have_credential: false,
        helper: { configured: 'store', plaintext: true, better: 'libsecret' },
      } as T;
    case 'clone_vault': {
      // Registers exactly like `create_vault` — the clone itself is git, which the mock does
      // not model. It *does* enforce the identity, because that rule is the point of the
      // command and a mock that skipped it would let the form ship a state the server refuses.
      if (!String(args.url ?? '').trim())
        throw new Error('a shared vault needs the URL of the repo to clone');
      if (!String(args.gitName ?? '').trim() || !String(args.gitEmail ?? '').trim())
        throw new Error('a shared vault needs your name and email');
      if (!String(args.gitEmail ?? '').includes('@'))
        throw new Error(`'${args.gitEmail}' is not an email address`);
      mockVaults.push({
        name: String(args.name ?? ''),
        path: String(args.path ?? ''),
        // A new or acquired vault has no opinion yet, which means notes only — the real default.
        git_assets_max: null,
        // Collect locally, publish nothing: publication cannot be recalled, so it is never assumed.
        supervision: { collect: true, publish: false },
        // A cloned vault has no snapshot repo yet — the backup panel is where one is set.
        restic_repo: null,
        // A clone *does* have a remote, so it gets the repository's name as its label.
        label:
          String(args.url ?? '')
            .trim()
            .replace(/\/$/, '')
            .split(/[/:]/)
            .pop()
            ?.replace(/\.git$/, '') || null,
        // A clone names its committer as part of the form, which is why this one is never null.
        identity: {
          name: String(args.gitName ?? ''),
          email: String(args.gitEmail ?? ''),
        },
      });
      const cloned: VaultInfo[] = mockVaults.map((v, i) => ({ ...v, default: i === 0 }));
      return cloned as T;
    }
    case 'restore_vault': {
      // Registers like the other two. The restore itself is restic, which the mock does not
      // model — but the refusals *are* modelled, because they are what the form must not be
      // able to walk past. No identity is demanded here, and that asymmetry with
      // `clone_vault` is deliberate: a clone has an audience, a restore has one user.
      if (!String(args.repo ?? '').trim())
        throw new Error('restoring needs the restic repository the backup is in');
      mockVaults.push({
        name: String(args.name ?? ''),
        path: String(args.path ?? ''),
        // A new or acquired vault has no opinion yet, which means notes only — the real default.
        git_assets_max: null,
        // Collect locally, publish nothing: publication cannot be recalled, so it is never assumed.
        supervision: { collect: true, publish: false },
        // A cloned vault has no snapshot repo yet — the backup panel is where one is set.
        restic_repo: null,
        // A restored vault has no remote until one is set.
        label: null,
        // The restore brings back a repository whose commits already carry a committer, but this
        // machine's git has not been told who is writing *now* — so the welcome screen still asks.
        identity: null,
      });
      const restored: VaultInfo[] = mockVaults.map((v, i) => ({ ...v, default: i === 0 }));
      return restored as T;
    }
    // Saved views. A real `.view` lives in the vault and is parsed server-side, which the mock
    // does not model — but it ships two, and the *second* one matters: a **filtered board**.
    //
    // Until it existed, neither the dev build nor any test could show the shape that cost the owner
    // an afternoon (2026-08-24): a `view: board` draws through the same renderer as the Board pane,
    // so a filter that removes a whole column removes it with nothing on screen to say so. A mock
    // that only ever answered an unfiltered timeline could not reproduce that, which is precisely
    // why it went unnoticed.
    // The paste path, mirroring the Rust closely enough for the dialog's tests to mean something:
    // a BibTeX title wins, then an identifier, then the raw text as a title.
    case 'create_paper': {
      const input = String(args.input ?? '').trim();
      const bib = /title\s*=\s*[{"]([^}"]+)[}"]/i.exec(input);
      const doi = /\b(10\.\d{4,9}\/\S+)/.exec(input);
      const arx = /arxiv\.org\/(?:abs|pdf)\/([\w.\/]+?)(?:\.pdf)?$|arxiv:\s*([\w.\/]+)/i.exec(
        input,
      );
      const props: Record<string, unknown> = {};
      if (doi) props.doi = doi[1];
      if (arx) props.arxiv = arx[1] ?? arx[2];
      const title = bib ? bib[1] : doi || arx || !input ? null : input;
      const meta: ObjectMeta = {
        id: `M0CKPAPER${String(mockPaperSeq++).padStart(16, '0')}`,
        type: 'note',
        title,
        preview: title ?? '',
        status: null,
        due: null,
        start: null,
        hard: false,
        created: new Date().toISOString(),
        updated: new Date().toISOString(),
        tags: ['paper'],
        assets: [],
        props,
        vault: String(args.vault || 'personal'),
      };
      return meta as T;
    }
    case 'paper_bibtex': {
      return '@article{mock2026,\n  title = {A mock paper}\n}\n' as T;
    }
    // Writable in the mock too, so the dev loop and tests exercise the path that used to require
    // a text editor. Kept in a module-level list so save/delete actually change what list_views
    // returns — a mock that accepted a write and reported the old list would hide the bug.
    case 'save_view': {
      const name = String(args.name ?? '').trim();
      if (!name) throw new Error('a view needs a name');
      mockSavedViews = mockSavedViews.filter((v) => v.name !== name);
      mockSavedViews.push({
        name,
        renderer: String(args.view ?? 'board') as ViewInfo['renderer'],
        group_by: args.group_by ? String(args.group_by) : null,
      });
      return mockSavedViews.slice() as T;
    }
    // Themes. The mock keeps them in memory the same way it keeps views, so a component test can
    // save one, list it and read it back without a server — which is the whole reason the theme
    // surface is four commands rather than a static URL.
    case 'list_themes':
      return mockThemes.slice() as T;
    case 'read_theme': {
      const name = String(args.name ?? '');
      const css = mockThemeCss.get(name);
      if (css === undefined) throw new Error(`there is no theme called '${name}'`);
      return css as T;
    }
    case 'save_theme': {
      const name = String(args.name ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, '-')
        .split(/\s+/)
        .join('-');
      const css = String(args.css ?? '');
      if (!name) throw new Error('a theme needs a name');
      // The same ceiling the backend enforces, so a test can exercise the refusal.
      if (css.length > 128 * 1024)
        throw new Error('this theme is too big, and the limit is 128 KB');
      mockThemes = mockThemes.filter((t) => t.name !== name);
      mockThemes.push({ name, vault: 'personal', bytes: css.length });
      mockThemeCss.set(name, css);
      return mockThemes.slice() as T;
    }
    case 'rename_theme': {
      const from = String(args.from ?? '');
      const to = String(args.to ?? '');
      const t = mockThemes.find((x) => x.name === from);
      if (!t) throw new Error(`there is no theme called '${from}'`);
      if (mockThemes.some((x) => x.name === to))
        throw new Error('there is already a theme called ' + to);
      mockThemeCss.set(to, mockThemeCss.get(from) ?? '');
      mockThemeCss.delete(from);
      mockThemes = mockThemes.map((x) => (x.name === from ? { ...x, name: to } : x));
      return mockThemes.slice() as T;
    }
    case 'delete_theme': {
      const name = String(args.name ?? '');
      mockThemes = mockThemes.filter((t) => t.name !== name);
      mockThemeCss.delete(name);
      return mockThemes.slice() as T;
    }
    case 'rename_view': {
      const from = String(args.from ?? '');
      const to = String(args.to ?? '');
      if (mockSavedViews.some((v) => v.name === to))
        throw new Error('there is already a view called ' + to);
      mockSavedViews = mockSavedViews.map((v) => (v.name === from ? { ...v, name: to } : v));
      return mockSavedViews.slice() as T;
    }
    case 'delete_view': {
      mockSavedViews = mockSavedViews.filter((v) => v.name !== String(args.name ?? ''));
      return mockSavedViews.slice() as T;
    }
    case 'list_views': {
      const views: ViewInfo[] = mockSavedViews.slice();
      // The views that come with the app are always listed, as the server lists them; whether
      // their groups are *shown* is the device's choice (`trackersShown` in `App.svelte`).
      views.push(...tracker.TRACKER_VIEWS);
      return views as T;
    }
    case 'log_days': {
      const a = args as { view: string; from: string; to: string; rows?: boolean };
      return tracker.logDays(notes, a) as T;
    }
    case 'health_trackers':
      return tracker.healthTrackers(notes) as T;
    case 'health_record':
      return tracker.healthRecord(notes) as T;
    case 'health_guidance':
      return healthGuidance(notes, String(args.day)) as T;
    case 'health_days':
      return tracker.healthDays(notes, args as { from: string; to: string; weeks?: boolean }) as T;
    case 'music_playlists':
      // As `music::playlists`: notes tagged `playlist`, their `note:` links in the body's order.
      return notes
        .filter((n) => n.tags.some((t) => t.toLowerCase() === 'playlist'))
        .sort((a, b) => (a.title ?? '').localeCompare(b.title ?? ''))
        .map((n) => ({
          id: n.id,
          title: n.title ?? '',
          songs: [...(noteDetail(n.id)?.body ?? '').matchAll(/note:([0-9A-Za-z]{26})/g)].map((m) =>
            m[1].toUpperCase(),
          ),
        })) as T;
    case 'music_notes':
    case 'songs_from_note': {
      // As `music::embedded_files` and the server's sound check: `![alt](asset:sha256-…)` embeds
      // whose file the stand-in was told is sound, songs excluded.
      const byAudio = new Map(
        notes
          .filter((n) => n.props.log === 'music' && typeof n.props.audio === 'string')
          .map((n) => [n.props.audio as string, n.id]),
      );
      const found = notes
        .map((n) => ({
          id: n.id,
          title: n.title ?? '',
          vault: n.vault,
          tracks: [
            ...(noteDetail(n.id)?.body ?? '').matchAll(
              /!\[([^\]]*)\]\(asset:sha256-([0-9a-f]{64})\)/g,
            ),
          ]
            .map((m) => ({ reference: `sha256:${m[2]}`, title: m[1].trim() }))
            .filter((t) => mockSoundRefs.has(t.reference))
            // A song's own file is the song: only its other tracks are listed.
            .filter((t) => !(n.props.log === 'music' && n.props.audio === t.reference))
            .map((t) => ({ ...t, song: byAudio.get(t.reference) ?? null })),
        }))
        .filter((n) => n.tracks.length);
      if (cmd === 'music_notes') return found as T;
      const n = found.find((x) => x.id === String(args.note ?? '').toUpperCase());
      if (!n) throw new Error('that note holds no audio');
      const ids: string[] = [];
      for (const t of n.tracks) {
        if (t.song) {
          ids.push(t.song);
          continue;
        }
        const [made] = (await handle('create_notes', {
          notes: [
            {
              title: t.title || n.title,
              body: `From [${n.title}](note:${n.id}).\n`,
              tags: [],
              start: '',
              props: { log: 'music', audio: t.reference, album: n.title },
            },
          ],
        })) as { id: string }[];
        ids.push(made.id);
      }
      return ids as T;
    }
    case 'music_library':
      return notes
        .filter((n) => n.props.log === 'music')
        .sort((a, b) => (a.title ?? '').localeCompare(b.title ?? ''))
        .map((n) => JSON.parse(JSON.stringify(n))) as T;
    case 'log_recent': {
      const a = args as { view: string; slot?: string; q?: string; limit?: number };
      return tracker.logRecent(notes, a) as T;
    }
    case 'log_recipes':
      return tracker.logRecipes(notes, args as { view: string }) as T;
    case 'log_nutrients':
      return tracker.logNutrients(notes, args as { view: string; day: string }) as T;
    case 'product_lookup':
      // One product the stand-in knows, as their answer is read; anything else they do not have.
      return (
        String(args.code) === '3017624010701'
          ? {
              name: 'Nutella (Ferrero)',
              english: { name: 'Hazelnut spreads', from: 'category' },
              sold_in: ['France', 'Italy'],
              registered: 'France',
              barcode: '3017624010701',
              serving_g: 15,
              per100: { kcal: 539, fat_mg: 30_900, sodium_ug: 43_000 },
              ingredients: 'sugar, palm oil, hazelnuts',
              page: 'https://world.openfoodfacts.org/product/3017624010701',
            }
          : null
      ) as T;
    case 'label_reader':
      return (
        mockLabelWhy
          ? { ready: false, model: '', why: mockLabelWhy }
          : { ready: true, model: 'stand-in', why: '' }
      ) as T;
    case 'read_label':
      // What a reader returns for a can of cola: the table as text, and nothing else.
      return {
        model: 'stand-in',
        text: [
          '| Per: | 100ml | 330ml (*) |',
          '|---|---|---|',
          '| Energy: | 180kJ/42kcal | 594kJ/139kcal (7%) |',
          '| Fat: | 0g | 0g (0%) |',
          '| of which saturates: | 0g | 0g (0%) |',
          '| Carbohydrate: | 10.6g | 35g (13%) |',
          '| of which sugars: | 10.6g | 35g (39%) |',
          '| Protein: | 0g | 0g (0%) |',
          '| Salt: | 0g | 0g (0%) |',
        ].join('\n'),
      } as T;
    case 'recipe_from_link': {
      // A page's recipe, in the shape the shell answers; the real reading is `fm_app::web_recipe`.
      const link = String(args.link ?? '');
      if (!link.startsWith('https://'))
        throw new Error(
          'Paste a link that starts with https:// — the address of the recipe’s page.',
        );
      return {
        title: 'Spaghetti alla carbonara',
        url: link,
        site: 'Un sito di ricette',
        ingredients: ['Spaghetti 320 g', 'Guanciale 150 g', 'Tuorli 6', 'Pecorino romano 50 g'],
        steps: ['Tagliate il guanciale.', 'Sbattete i tuorli con il pecorino.', 'Unite tutto.'],
        yield_text: '4 persone',
        servings: 4,
        prep_minutes: 10,
        cook_minutes: 15,
      } as T;
    }
    // A page read from what the browser already has (`recipe_from_page`): the same answer as a link.
    case 'recipe_from_page': {
      const url = String(args.url ?? '');
      if (!/^https?:\/\//.test(url))
        throw new Error('Only a web page can be kept from the browser.');
      return handle<T>('recipe_from_link', { link: url.replace(/^http:/, 'https:') });
    }
    // A page kept from formicaria's browser (`clip_save`): the note, with the link to its copy at
    // the end, as `fm_app::clip` writes it. The copy itself is not stored in the mock.
    case 'clip_save': {
      const url = String(args.url ?? '');
      if (!/^https?:\/\//.test(url))
        throw new Error('Only a web page can be kept from the browser.');
      const title = String(args.title ?? '');
      const body = `${String(args.body ?? '').trimEnd()}\n\n[A copy of the page as it was saved](asset:sha256-0000)\n`;
      return captureNote(`# ${title}\n\n${body}`, String(args.vault ?? '')) as T;
    }
    case 'recipe_libraries':
      // Every carried collection, each naming itself — as `fm_app::log::recipe_libraries`.
      return [
        await handle('recipe_library', { book: 'nhlbi' }),
        await handle('recipe_library', { book: 'wikibooks' }),
      ] as T;

    case 'recipe_library':
      // The Italian collection: one recipe, in the shape of `recipes-wikibooks.json`.
      if (args.book === 'wikibooks')
        return {
          key: 'wikibooks',
          label: 'Wikibooks',
          source: 'Wikibooks, Libro di cucina — Ricette (it.wikibooks.org)',
          licence: 'CC BY-SA 4.0',
          licence_url: 'https://creativecommons.org/licenses/by-sa/4.0/',
          home: 'https://it.wikibooks.org/wiki/Libro_di_cucina/Ricette',
          seen: '2026-10-18',
          language: 'it',
          recipes: [
            {
              id: 'wikibooks-risotto-alla-milanese',
              title: 'Risotto alla milanese',
              url: 'https://it.wikibooks.org/wiki/Libro_di_cucina/Ricette/Risotto_alla_milanese',
              authors_url:
                'https://it.wikibooks.org/w/index.php?title=Libro_di_cucina/Ricette/Risotto_alla_milanese&action=history',
              region: 'Lombardia',
              yield: 'Per 4 persone',
              servings: 4,
              ingredients: ['320 g di riso Carnaroli', '1 bustina di zafferano', '50 g di burro'],
              steps: ['Tostare il riso nel burro.', 'Portare a cottura con il brodo.'],
            },
          ],
        } as T;
      // One recipe, in the shape of the carried file; the real ones are `recipes-nhlbi.json`.
      return {
        key: 'nhlbi',
        label: 'NHLBI',
        source: 'National Heart, Lung, and Blood Institute',
        home: 'https://www.nhlbi.nih.gov/',
        seen: '2026-10-12',
        recipes: [
          {
            id: 'nhlbi-vegetable-stew',
            title: 'Vegetable Stew',
            url: 'https://www.nhlbi.nih.gov/vegetable-stew',
            yield: '8 servings; Serving Size: 1¼ C',
            servings: 8,
            ingredients: ['3 C water', '1 C diced tomatoes'],
            steps: ['Heat water in a large pot.', 'Serve hot.'],
            notes: ['Tip: Good with bread.'],
            per_serving: { kcal: 119, fat_mg: 1000, sodium_ug: 196_000 },
          },
        ],
      } as T;
    case 'remind_set':
      return undefined as T;
    case 'reminders': {
      // As `reminders.rs`, in small: unfinished notes with a date from that day on.
      const from = String(args.from ?? '');
      return notes
        .filter((n) => !n.props.log && n.status !== 'done' && n.props.remind !== 'off')
        .flatMap((n) =>
          (['start', 'due'] as const).flatMap((what) => {
            const at = n[what];
            if (!at || at.slice(0, 10) < from) return [];
            return [
              {
                id: n.id,
                title: n.title ?? '',
                at: at.length > 10 ? at.slice(0, 16) : `${at}T09:00`,
                what,
                all_day: at.length <= 10,
              },
            ];
          }),
        )
        .sort((a, b) => a.at.localeCompare(b.at)) as T;
    }
    case 'exercise_library':
      // Two cards and a video in the shape of the carried files (`exercises.json`).
      return {
        seen: '2026-10-12',
        sources: [
          {
            id: 'nhs',
            by: 'NHS website',
            credit: 'Information from the NHS website',
            as_at: '121026',
            licence:
              'Information from the NHS website is licensed under the Open Government Licence v3.0',
            licence_url:
              'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
            home: 'https://www.nhs.uk/live-well/exercise/',
          },
          {
            id: 'army',
            by: 'U.S. Army',
            credit: 'Source: U.S. Army, ATP 7-22.02',
            licence: 'Approved for public release; distribution unlimited',
            home: 'https://armypubs.army.mil/',
          },
        ],
        exercises: [
          {
            id: 'nhs-wall-press-up',
            source: 'nhs',
            name: 'Wall press-up',
            url: 'https://www.nhs.uk/live-well/exercise/strength-exercises/',
            ref: 'Strength exercises · page last reviewed 28 February 2024',
            group: 'Strength exercises',
            equipment: 'chair or wall',
            area: 'upper-push',
            steps: ['Stand at arm’s length from the wall.', 'Slowly bend your arms.'],
            dose: 'Attempt 3 sets of 5 to 10 repetitions.',
          },
          {
            id: 'army-deadlift',
            source: 'army',
            name: 'Deadlift',
            url: 'https://armypubs.army.mil/',
            ref: 'paragraph 14-8 · Free Weight Training',
            group: 'Free Weight Training',
            equipment: 'free weights',
            area: 'lower-pull',
            about: 'The Deadlift is a Free Weight Core exercise.',
            start: 'The starting position for the Deadlift is the Forward Leaning Stance position.',
            steps: ['From the starting position, extend the hips and knees.'],
            notes: ['Do not drop the weight.'],
          },
        ],
        videos: [
          {
            exercise: 'Deadlift',
            url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
            title: 'How to deadlift',
            channel: 'A Trainer',
            tier: 'trainer',
            views: 1_200_000,
            cards: ['army-deadlift'],
          },
        ],
        videos_seen: '2026-10-12',
        // The safety tips and a link, in the shape of `exercise-advice.json`.
        safely: {
          title: 'Safety Tips',
          by: 'National Institute on Aging',
          credit: 'Text from the National Institute on Aging, National Institutes of Health',
          work: 'Workout to Go: A Sample Exercise Routine from the National Institute on Aging at NIH (2015)',
          url: 'https://www.govinfo.gov/',
          licence:
            'Unless otherwise indicated, text within materials on the NIA website is in the public domain and may be reused without our permission.',
          licence_url: 'https://www.nia.nih.gov/about/policies',
          for: ['bar', 'free weights', 'machine'],
          tips: [
            {
              head: 'Use smooth, steady movements when lifting weights.',
              text: 'To prevent injury, don’t jerk or thrust weights into position.',
            },
            {
              head: 'Stop if you feel pain.',
              text: 'You might feel some soreness after you exercise, but exercise should not hurt or make you feel really tired.',
            },
          ],
        },
        links: {
          'army-deadlift': [
            {
              title: 'Deadlift',
              url: 'https://www.acefitness.org/resources/everyone/exercise-library/6/deadlift/',
              by: 'American Council on Exercise',
            },
          ],
        },
        links_seen: '2026-10-18',
      } as T;
    case 'log_kitchen':
      return notes
        .filter((x) => x.props.kitchen && !x.props.log)
        .map((x) => ({ id: x.id, title: x.title ?? '' }))
        .sort((a, b) => a.title.localeCompare(b.title)) as T;
    case 'log_products':
      return tracker.logProducts(notes) as T;
    case 'log_routines':
      return tracker.logRoutines(notes, args as { view: string }) as T;
    case 'plan_library':
      return plan.planLibrary(notes, args as { group: string }) as T;
    case 'plan_watch':
      return plan.planWatch(notes, args as { group: string; day: string }) as T;
    case 'plan_profile':
      return plan.planProfile(notes) as T;
    case 'plan_preview':
      return plan.planPreview(notes, args as { id: string }) as T;
    case 'plan_progress':
      return plan.planProgress(
        notes,
        args as { group: string; day: string; planned?: boolean },
      ) as T;
    case 'coach':
      return coachMock.coach(notes, args as { day: string; from: string; to: string }) as T;
    case 'coach_progress':
      return coachMock.coachProgress(notes, args as { day: string; weeks?: number }) as T;
    case 'match_planned':
      return coachMock.matchPlanned(notes, args as { day?: string }) as T;
    case 'accept_match':
      return coachMock.acceptMatch(
        notes,
        args as { planned: string; imported: string },
        bodyOverrides,
      ) as T;
    case 'create_notes': {
      const drafts = (args.notes ?? []) as NoteDraft[];
      const made = tracker.createNotes(notes, drafts);
      // As the server builds one: a status is the note's own field, the body is kept, and a note
      // with no title is known by its first line.
      return made.map((m, i) => {
        const x = notes.find((n) => n.id === m.id)!;
        const d = drafts[i];
        if (typeof x.props.status === 'string') {
          x.status = x.props.status;
          delete x.props.status;
        }
        bodyOverrides.set(x.id, d.body ?? '');
        if (!x.title) {
          x.title = null;
          x.preview = (d.body ?? '').split('\n').find((l) => l.trim()) ?? '';
        }
        return JSON.parse(JSON.stringify(x)) as ObjectMeta;
      }) as T;
    }
    case 'set_properties': {
      const props = (args.props ?? {}) as Record<string, string | number>;
      return tracker.setProperties(notes, String(args.id), props) as T;
    }
    case 'food_search':
      return tracker.foodSearch(String(args.q ?? ''), Number(args.limit ?? 20)) as T;
    case 'food_get':
      return tracker.foodGet(String(args.id)) as T;
    case 'pack_status':
      return tracker.packStatus() as T;
    case 'run_view': {
      const def = tracker.trackerDef(String(args.name ?? ''));
      if (def) {
        const result: ViewResult = {
          name: String(args.name),
          renderer: 'totals',
          group_by: null,
          filters: [],
          rows: [],
          totals: def.totals ? tracker.pinnedDef(notes, def.totals) : def.totals,
          group: def.group,
        };
        return result as T;
      }
      // The board view answers a board with its filtered column genuinely absent — the same thing
      // the server does, and the only way a test can assert that the column comes back.
      if (String(args.name ?? '') === 'Active') {
        const full = buildBoard(MOCK_VIEW_HIDDEN.key);
        const result: ViewResult = {
          name: 'Active',
          renderer: 'board',
          group_by: MOCK_VIEW_HIDDEN.key,
          // The words ride with the payload, exactly as the Rust sends them.
          filters: [`${MOCK_VIEW_HIDDEN.key} is not ${MOCK_VIEW_HIDDEN.value}`],
          board: {
            group_by: MOCK_VIEW_HIDDEN.key,
            columns: full.columns.filter((c) => c.value !== MOCK_VIEW_HIDDEN.value),
          },
        };
        return result as T;
      }
      // Reuse the mock's own note set; the sample view just lists them like the timeline.
      const rows = notes.filter(isNote).sort((a, b) => b.created.localeCompare(a.created));
      const result: ViewResult = {
        name: String(args.name ?? ''),
        renderer: 'timeline',
        group_by: null,
        filters: [],
        rows,
      };
      return result as T;
    }
    case 'web_resource':
      // A page's files in the browser stand-in: none can be had, so a copy keeps their addresses.
      return null as T;
    case 'video_library':
      return notes
        .filter((n) => n.props.log === 'video')
        .sort((x, y) => (x.title ?? '').localeCompare(y.title ?? '')) as T;
    case 'video_collections':
      return notes
        .filter((n) => n.tags.includes('collection'))
        .map((n) => ({ id: n.id, title: n.title ?? '', songs: [] })) as T;
    case 'subsonic':
      return { ...mockSubsonic } as T;
    case 'subsonic_set': {
      const c = args as { on?: boolean; renew?: boolean };
      if (typeof c.on === 'boolean') mockSubsonic.on = c.on;
      if (c.renew || !mockSubsonic.password) mockSubsonic.password = `pw${Date.now() % 100000}`;
      return { ...mockSubsonic } as T;
    }
    case 'media_tools':
      return {
        ytdlp: mockMediaJobs.length > 0,
        ffmpeg: mockMediaJobs.length > 0,
        ytdlp_version: '2026.10.26',
        ffmpeg_version: '9.0.2',
        supported: true,
      } as T;
    case 'media_probe': {
      const url = String(args.url ?? '');
      if (!/^https?:\/\//.test(url)) throw new Error('No media was found at this address.');
      if (url.includes('drm')) throw new Error('This media is protected (DRM): it cannot be kept.');
      return {
        title: 'Leafcutters at night',
        uploader: 'Ant Channel',
        duration: 61,
        site: 'Youtube',
        live: false,
        video: true,
        audio: true,
        heights: [360, 720, 1080],
      } as T;
    }
    case 'media_save': {
      // Done at once in the stand-in: the note it becomes, as the server writes it.
      const a = args as Record<string, unknown>;
      mockMediaAsks.push({ ...a });
      const id = mockMediaJobs.length + 1;
      const into = String(a.into);
      let note: string | null = String(a.note ?? '') || null;
      if (into !== 'note') {
        const [made] = (await handle('create_notes', {
          notes: [
            {
              title: 'Leafcutters at night',
              body: '',
              tags: [],
              start: '',
              props:
                into === 'music'
                  ? { log: 'music', artist: 'Ant Channel', audio: 'sha256:0000', source: a.url }
                  : { log: 'video', channel: 'Ant Channel', video: 'sha256:0000', source: a.url },
            },
          ],
        })) as { id: string }[];
        note = made.id;
      }
      mockMediaJobs.push({
        id,
        url: String(a.url),
        title: 'Leafcutters at night',
        what: a.what as 'video' | 'audio' | 'mp3',
        state: 'done',
        progress: 1,
        error: null,
        note,
      });
      return { id } as T;
    }
    case 'asset_paths':
      return ((args.references as string[]) ?? []).map((r) =>
        r ? `/data/files/blobs/${r.replace(/^sha256:/, '')}` : null,
      ) as T;
    case 'media_args':
      return {
        runs: [
          [
            '-f',
            'ba[ext=m4a]/ba[acodec^=mp4a]',
            '-o',
            `${String(args.dir)}/media.%(ext)s`,
            '--',
            String((args.ask as { url?: string })?.url),
          ],
        ],
        join: false,
      } as T;
    case 'media_probe_read':
      return { ...((await handle('media_probe', { url: 'https://v.example/w' })) as object) } as T;
    case 'media_explain':
      return (
        String(args.stderr).includes('DRM')
          ? 'This media is protected (DRM): it cannot be kept.'
          : 'The media could not be fetched.'
      ) as T;
    case 'media_keep': {
      const ask = args.ask as { into?: string; url?: string };
      const [made] = (await handle('create_notes', {
        notes: [
          {
            title: String((args.info as { title?: string })?.title ?? 'media'),
            body: '',
            tags: [],
            start: '',
            props:
              ask.into === 'videos'
                ? { log: 'video', video: 'sha256:0000' }
                : { log: 'music', audio: 'sha256:0000', source: ask.url },
          },
        ],
      })) as { id: string }[];
      return { note: made.id } as T;
    }
    case 'media_jobs':
      return mockMediaJobs.map((j) => ({ ...j })) as T;
    case 'media_cancel':
      return null as T;
    // The usage diary (2026-11-20): this device's, a few lines in memory here.
    case 'diary_status':
      return diaryStatusNow() as T;
    case 'diary_set':
      mockDiary.on = !!args.on;
      return diaryStatusNow() as T;
    case 'diary_forget':
      mockDiary.lines = [];
      return diaryStatusNow() as T;
    case 'diary_note':
      if (mockDiary.on) mockDiary.lines.push(...((args.events as unknown[]) ?? []));
      return {} as T;
    case 'privacy':
      return { ...mockPrivacy, sites_off: [...mockPrivacy.sites_off] } as T;
    case 'set_privacy': {
      const c = args as Record<string, unknown>;
      if (typeof c.search === 'string') {
        if (!mockPrivacy.engines.some((e) => e.key === c.search))
          throw new Error(`no search engine called ${c.search}`);
        mockPrivacy.search = c.search;
      }
      if (typeof c.dns === 'string') {
        if (!mockPrivacy.resolvers.some((r) => r.key === c.dns))
          throw new Error(`no resolver called ${c.dns}`);
        mockPrivacy.dns = c.dns;
      }
      for (const k of [
        'trackers',
        'ads',
        'cookies',
        'clean_links',
        'gpc',
        'https_always',
        'app_trackers',
        'ddg',
        'more_sites',
        'around',
        'fire_on_close',
      ] as const)
        if (typeof c[k] === 'boolean') mockPrivacy[k] = c[k] as boolean;
      const site = (x: unknown) =>
        String(x)
          .toLowerCase()
          .replace(/^[a-z]+:\/\//, '')
          .split(/[/?#:]/)[0]
          .replace(/^www\./, '');
      if (typeof c.site_off === 'string' && !mockPrivacy.sites_off.includes(site(c.site_off)))
        mockPrivacy.sites_off = [...mockPrivacy.sites_off, site(c.site_off)].sort();
      if (typeof c.site_on === 'string')
        mockPrivacy.sites_off = mockPrivacy.sites_off.filter((x) => x !== site(c.site_on));
      if (typeof c.fireproof_add === 'string') {
        const s = site(c.fireproof_add);
        if (!s.includes('.')) throw new Error('which site?');
        if (!mockPrivacy.fireproof.includes(s))
          mockPrivacy.fireproof = [...mockPrivacy.fireproof, s].sort();
      }
      if (typeof c.fireproof_remove === 'string')
        mockPrivacy.fireproof = mockPrivacy.fireproof.filter((x) => x !== site(c.fireproof_remove));
      if (c.fire === true) mockPrivacy.fired += 1;
      mockPrivacy.v += 1;
      return {
        ...mockPrivacy,
        sites_off: [...mockPrivacy.sites_off],
        fireproof: [...mockPrivacy.fireproof],
      } as T;
    }
    case 'clock':
    case 'set_clock': {
      // The app's clock (2026-10-24): the mock's is this browser's zone, or what a test chose.
      if (cmd === 'set_clock') mockClockZone = String(args.zone ?? '').trim();
      return mockClock() as T;
    }
    case 'ping':
      // Nothing writes this vault but us, so it never moves under the app. `git: true`
      // because the mock models a working machine; the no-git path is exercised for real.
      // `generation: 0` pairs with `changed: false`: the mock vault never moves, so a client
      // beating against it keeps sending `since: 0` and keeps being told it is current.
      return {
        clock: mockClock(),
        changed: false,
        generation: 0,
        git: true,
        restic: true,
        skipped: [],
        // Every configured vault opens in the mock; `setUnopenedVaults` is how a test stands in for
        // one that does not, the same way `setConflicts` stands in for a conflict git alone can make.
        unopened_vaults: mockUnopenedVaults,
      } as T;
    case 'open_skipped':
    case 'read_skipped':
    case 'resolve_skipped':
      // Nothing here is ever unreadable, so these are only reachable from a hand-crafted
      // call. Fail the way the real arms do rather than pretending they worked.
      throw new Error('not a currently-unreadable note');
    case 'commit': {
      // **A commit records what git did not have**, including notes an earlier process wrote and
      // never staged (`App::load` re-adopts them). The mock used to answer a flat "nothing to
      // commit", which meant no test could see that the "not in history" count is a fact about git
      // that a commit changes. The mock vault is never mid-merge, so there are no conflicts.
      const vault = String(args.vault);
      const had = mockUnrecorded.find((u) => u.vault === vault);
      mockUnrecorded = mockUnrecorded.filter((u) => u.vault !== vault);
      // A commit is exactly the event "how long since this vault saved anything" measures, so it
      // has to move here — otherwise the elapsed chip could only ever be developed against a
      // number that never changes, which is the state that hides a stale one.
      if (had) mockLastCommits[vault] = Math.floor(Date.now() / 1000);
      return { committed: !!had, conflicts: [] } as T;
    }
    case 'backup': {
      // A snapshot the mock actually remembers, so `backup_latest` below has something true to
      // say afterwards. Without this the panel's "last backed up" line could only ever be
      // developed against "never", which is the one state that needs no design.
      const v = mockVault(args.vault);
      if (mockRestic[v.name] && mockResticPassword) {
        mockLastBackup[v.name] = new Date().toISOString();
      }
      // **What went in.** The command answered `void` until 2026-09-05, so the panel had nothing
      // to say and said a fixed phrase instead. `contents: null` — the snapshot was written and
      // restic did not describe it — is a state the backend can produce and this mock therefore
      // must be able to, but it is not produced at random: a branch that appears on some runs and
      // not others is one nobody develops against. Set it by hand to see that line.
      const run: BackupRun = {
        vault: v.name,
        notes_dir: 'notes',
        blobs: true,
        contents: {
          id: 'a1b2c3d4',
          files_new: 3,
          files_changed: 1,
          files_unmodified: 214,
          bytes_processed: 48_200_000,
          bytes_added: 1_900_000,
        },
      };
      return run as T;
    }
    // **Three answers, not two.** `unavailable` is "this machine cannot tell you"; `id: null`
    // with no `unavailable` is "the repository opened and has never been written to". Collapsing
    // them is exactly the mistake the real command is shaped to prevent, so the mock keeps them
    // apart too — a mock that permits a state the backend cannot produce costs more than none.
    case 'backup_latest': {
      const v = mockVault(args.vault);
      const repo = mockRestic[v.name] ?? null;
      const unavailable = !repo
        ? 'this vault has no media-backup repository configured, so there is nothing to ask'
        : !mockResticPassword
          ? 'no restic password is set on this machine, so the repository cannot be opened'
          : null;
      const time = unavailable ? null : (mockLastBackup[v.name] ?? null);
      const latest: LatestBackup = {
        vault: v.name,
        id: time ? 'a1b2c3d4' : null,
        time,
        paths: time ? [`/home/you/${v.name}/notes`, `/home/you/${v.name}/blobs`] : [],
        unavailable,
      };
      return latest as T;
    }
    case 'backup_status': {
      // `satisfies` and not a bare `as T`: this file's whole job is to answer exactly
      // what the Rust answers, and a plain cast lets it drift silently — which it had,
      // still carrying a top-level restic long after restic became per vault.
      const status: BackupStatus = {
        vaults: gitVaults.map((v) => ({
          name: v.name,
          remote: v.remote,
          unpushed: v.remote ? 2 : null,
          remote_moved: v.remote ? false : null,
          conflicts: [],
          // The real rule: restic installed, this vault has a repo, and a password is set. All
          // three, because "ready" must mean the backup would actually run.
          restic_ready: !!mockRestic[v.name] && mockResticPassword,
          assets_pending: 0,
          assets_pending_bytes: 0,
        })),
        git: true,
        restic: true,
        restic_password_set: mockResticPassword,
      };
      return status as T;
    }
    // Media backup, modelled with the two things that actually go wrong: restic missing, and a
    // password that was never set. A mock that always succeeded would leave the panel's honest
    // branches unexercised — the failure this file has been caught by twice.
    case 'set_restic_repo': {
      const v = mockVault(args.vault);
      const repo = String(args.repo ?? '').trim();
      mockRestic[v.name] = repo || null;
      return handle<T>('backup_status', {});
    }
    case 'set_restic_password': {
      if (!String(args.password ?? '').trim()) {
        throw new Error('an empty password would lock you out of your own backups');
      }
      mockResticPassword = true;
      return handle<T>('backup_status', {});
    }
    case 'clear_restic_password':
      mockResticPassword = false;
      return handle<T>('backup_status', {});
    // The welcome screen's first call. Modelled because the screen's whole promise is that a
    // failing *remote* leaves the name standing — which is only visible if the two are separate
    // here as well.
    case 'set_identity': {
      const v = mockVault(args.vault);
      const name = String(args.name ?? '').trim();
      const email = String(args.email ?? '').trim();
      if (!name || !email) throw new Error('a committer needs both a name and an email');
      v.identity = { name, email };
      const vaults = mockVaults.find((m) => m.name === v.name);
      if (vaults) vaults.identity = { name, email };
      return undefined as T;
    }
    case 'set_git_remote': {
      const v = mockVault(args.vault);
      const name = String(args.name ?? '').trim();
      const email = String(args.email ?? '').trim();
      if (name && email) v.identity = { name, email };
      // The same rule fm-core enforces: a vault gains an audience only once
      // someone real owns it. Mirrored here so the mock cannot drift into
      // promising a flow the real backend refuses.
      if (!v.identity) {
        throw new Error(
          'tell us who you are first — your name and email sign every commit you share',
        );
      }
      v.remote = String(args.url ?? '').trim() || null;
      return undefined as T;
    }
    case 'push':
      return 2 as T;
    case 'pull':
      // Nothing to pull from: there is no vault and no remote here.
      return { merged: 0, conflicts: [], kept: [] } satisfies PullResult as T;
    default:
      throw new Error(`mock: unknown command ${cmd}`);
  }
}
