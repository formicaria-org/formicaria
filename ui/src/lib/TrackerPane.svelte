<script lang="ts" module>
  /// A day chosen in one view of a group, for the view that is about to show it.
  const waiting = new Map<string, string>();
  const carried = {
    give: (pane: string, day: string) => void waiting.set(pane, day),
    take: (pane: string) => {
      const day = waiting.get(pane);
      waiting.delete(pane);
      return day;
    },
  };
</script>

<script lang="ts">
  // What a `totals` view is mounted in: it holds the chosen day, asks for that day's numbers, and
  // opens whichever add sheet the view's group names. The renderers under it stay pure.
  //
  // It asks for its own data — like a note pane, and unlike the board — because a view's feed is
  // keyed by its name and a day is not part of a name. The feed it is handed is used as a signal:
  // when the app refreshes (an undo, another device's change), this asks again.
  import { untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import { stepped, swipe } from './swipe';
  import { holdKeyboard } from './keyboard';
  import Totals from '../renderers/Totals.svelte';
  import Trends from '../renderers/Trends.svelte';
  import SessionScreen from './training/SessionScreen.svelte';
  import HealthScreen from './health/HealthScreen.svelte';
  import * as nav from './nav.svelte';
  import {
    logDays,
    logKitchen,
    logRecent,
    logRecipes,
    logRoutines,
    planProgress,
    recipeLibraries,
  } from './ipc';
  import type { Dish } from './plan/measure';
  import { exercises } from './training/exercises';
  import * as trackers from './trackers.svelte';
  import { createNotesUndoable, deleteUndoable, setPropertiesUndoable, undo } from './undo.svelte';
  import { addDays, clockOf, dayLabel, dayOf, nowClock, today as todayNow } from './units';
  import { plannedCopies } from './training/coach';
  import type { Feed, Pane } from './panes';
  import type {
    DayTotals,
    LogDays,
    NoteDraft,
    ObjectMeta,
    RecentItem,
    PlanProgress,
    Routine,
    TotalsDef,
    ViewGroup,
  } from './types';

  interface Props {
    pane: Pane;
    feed: Feed | undefined;
    /** Counts up each time the group's add control is pressed outside this pane. */
    addSignal?: number;
    /** Draw the group's views as a control in the pane — wherever the phone's group bar is not. */
    tabs?: boolean;
    /** The view asked for, while this one stays drawn until it has arrived: its tab is marked. */
    going?: string;
    onchange: (patch: Partial<Pane>) => void;
    onsaved: () => void;
    /** Open a note in the workspace — a recipe's own note, to write its method and times in. */
    onopen?: (id: string) => void;
    /** A touch has begun that may become a swipe: these feeds may be wanted in a moment. */
    onahead?: (keys: string[]) => void;
  }
  let {
    pane,
    feed,
    addSignal = 0,
    tabs = false,
    going,
    onchange,
    onsaved,
    onopen,
    onahead,
  }: Props = $props();

  /// **What is on screen: a view's name with its own definition, changed together.** Stepping to
  /// another of the group's views leaves the feed empty for a moment; reading the definition
  /// straight from it would blank the screen between every two tabs, and would for an instant ask
  /// for the new view's days with the old view's definition.
  let held = $state<{ view: string; def: TotalsDef; group: ViewGroup | undefined } | null>(null);
  $effect(() => {
    const t = feed?.view?.totals;
    if (t && pane.viewName) held = { view: pane.viewName, def: t, group: feed?.view?.group };
  });
  const def = $derived(held?.def);
  const group = $derived(held?.group ?? feed?.view?.group);
  const view = $derived(held?.view ?? '');
  /// The tab to mark: where the person asked to go, even before it has arrived.
  const wanted = $derived(going ?? pane.viewName ?? view);
  /// **The view being left is only something to look at** until the next has come: a press on it
  /// would act on a view the person has already left, and a screen reader would read it out.
  const leaving = $derived(!!going && going !== pane.viewName);
  /// A group with more tabs than a phone is wide scrolls its bar; the tab in front is kept in it.
  let tabsEl = $state<HTMLElement | null>(null);
  $effect(() => {
    void wanted;
    const on = tabsEl?.querySelector<HTMLElement>('button.on');
    if (on && typeof on.scrollIntoView === 'function')
      on.scrollIntoView({ inline: 'center', block: 'nearest' });
  });

  const today = todayNow();
  /// **The chosen day outlives a step to another of the group's views.** The pane is built anew
  /// when its view changes, so a day chosen on one tab (a bar of the trend, a day of the week)
  /// was lost on the way to the tab that shows it — and the day screen opened on today. It is
  /// handed across here, once, by the pane's id.
  let selected = $state(untrack(() => carried.take(pane.id)) ?? today);
  let span = $state(7);

  let day = $state<DayTotals | null>(null);
  let before = $state<DayTotals | null>(null);
  let strip = $state<DayTotals[]>([]);
  /// What the values the person follows fill towards when no target was set (`log_days`).
  let references = $state<NonNullable<LogDays['references']>>({});
  let range = $state<DayTotals[]>([]);
  let last = $state<RecentItem[]>([]);
  let routines = $state<Routine[]>([]);
  /// **A day of the week, opened** (`decisions.md#ui`, 2026-10-12, *Fitness is the week, the
  /// exercises and the regime*): the week is the view; pressing one of its days shows that day's
  /// session in its place, and Back returns to the week. Closing it puts today in front again.
  let dayOpen = $state(false);
  /// Only a day that was open is closed: this also runs as the screen is built, and putting today in
  /// front then undid a day handed across from Trends (`carried`; 2026-11-05).
  let wasOpen = false;
  $effect(() => {
    if (dayOpen) {
      nav.openLayer(`fitness-day:${pane.id}`, () => (dayOpen = false));
      wasOpen = true;
    } else {
      nav.closeLayer(`fitness-day:${pane.id}`);
      if (wasOpen && untrack(() => selected) !== today) selected = today;
      wasOpen = false;
    }
  });
  $effect(() => () => nav.closeLayer(`fitness-day:${pane.id}`));
  // **Another tab closes the day**: a day belongs to the week it was opened from, and kept open
  // under another tab its entry made Back from that tab land on the week (2026-10-20).
  $effect(() => {
    void view;
    untrack(() => (dayOpen = false));
  });
  /// The chosen day against the diet the person follows, when they follow one.
  let followed = $state<PlanProgress | null>(null);
  /// The exercises that have a card, so a session can offer "How" beside the ones it knows.
  /// Asked for once a session screen is in front. The card opens over the session, so the
  /// session stays where it was.
  let cardNames = $state<string[]>([]);
  let how = $state<string | null>(null);
  $effect(() => {
    if (how) nav.openLayer(`card-sheet:${pane.id}`, () => (how = null));
    else nav.closeLayer(`card-sheet:${pane.id}`);
  });
  $effect(() => () => nav.closeLayer(`card-sheet:${pane.id}`));
  $effect(() => {
    if (def?.add !== 'workout' || cardNames.length) return;
    void exercises()
      .then((l) => (cardNames = l.exercises.map((e) => e.name)))
      .catch(() => undefined);
  });
  /// What could be had to close a gap: the person's recipes (a serving of each, and how much of
  /// each is in the kitchen) and the recipes carried in the app. Asked for only when a diet is
  /// followed and something is off, and never the reason a day fails to draw.
  let dishes = $state<Dish[]>([]);
  let dishesFor = '';
  $effect(() => {
    const off = followed?.checks.some((c) => c.per === 'day' && c.state === 'under');
    if (!off || !view || dishesFor === view) return;
    dishesFor = view;
    void Promise.all([logRecipes(view), recipeLibraries(), logKitchen()])
      .then(([own, libs, kitchen]) => {
        const names = new Set(kitchen.map((k) => k.title.trim().toLowerCase()));
        dishes = [
          ...own.map((r) => ({
            title: r.title,
            from: 'yours',
            ref: `recipe/${r.recipe}`,
            per_serving: Object.fromEntries(
              Object.entries(r.sums).map(([k, v]) => [
                k,
                Math.round(v.sum / Math.max(1, r.servings)),
              ]),
            ),
            have: {
              n: r.ingredients.filter((i) => names.has((i.title ?? '').trim().toLowerCase()))
                .length,
              of: r.ingredients.length,
            },
          })),
          // Every carried collection the same; only a recipe with figures can be a dish here.
          ...libs.flatMap((lib) =>
            lib.recipes
              .filter((r) => r.per_serving)
              .map((r) => ({
                title: r.title,
                from: lib.label,
                ref: `${lib.key}/${r.id}`,
                per_serving: r.per_serving ?? {},
              })),
          ),
        ];
      })
      .catch(() => (dishes = []));
  });
  let failed = $state('');

  /// The strip is a fortnight ending today, or around the chosen day once that is further back.
  /// …and it runs a week past today, so a meal can be planned ahead.
  /// **The strip's oldest day moves it back** (2026-11-13): it holds six days behind today, and the
  /// day before steps only within the strip, so its first day must already re-centre it — else the
  /// day before did nothing there, and no day further back could be reached.
  const AHEAD = 7;
  const stripEnd = $derived(
    selected > addDays(today, AHEAD - 13) ? addDays(today, AHEAD) : addDays(selected, 6),
  );

  let asked = 0;
  async function load() {
    // The plan screen asks for its own week (`plan/PlanScreen.svelte`).
    // These screens ask for what they show themselves.
    // …and so does the week, until one of its days is opened: then it is a day like any other.
    // The Health diary asks for its own days (`health_days`); it has no metrics to total.
    if (
      !def ||
      !view ||
      ['plan', 'menu', 'cards', 'library', 'videos'].includes(def.span) ||
      def.add === 'health'
    )
      return;
    if ((def.span === 'week' || def.span === 'coach') && !dayOpen) return;
    const mine = ++asked;
    try {
      if (def.span === 'range') {
        const r = await logDays(view, addDays(today, -(span - 1)), today);
        if (mine === asked) range = r.days;
        return;
      }
      // **One ask for the strip, the day and the day before it.** Each ask is a pass over the
      // whole vault on the other side, so the screen makes one (`crates/fm-app/tests/perf.rs`).
      const [all, recent, kept, held] = await Promise.all([
        logDays(view, addDays(stripEnd, -14), stripEnd, true),
        def.add === 'workout' ? logRecent(view, { limit: 50 }) : Promise.resolve([]),
        def.add === 'workout' ? logRoutines(view) : Promise.resolve([]),
        // Never the reason a day fails to draw.
        def.add === 'food'
          ? planProgress('food', selected).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (mine !== asked) return; // a later ask has already answered
      strip = all.days.slice(1);
      references = all.references ?? {};
      before = all.days.find((d) => d.day === addDays(selected, -1)) ?? null;
      day = all.days.find((d) => d.day === selected) ?? null;
      last = recent;
      routines = kept;
      followed = held;
      failed = '';
    } catch (e) {
      if (mine === asked) failed = String(e);
    }
  }
  $effect(() => {
    // Ask again whenever any of these change — the feed included, which is the app saying
    // "something was written".
    void feed;
    void view;
    void selected;
    void span;
    void dayOpen;
    void load();
  });
  function pick(d: string) {
    if (d === selected) return;
    day = null; // the old day's entries must not sit under the new day's date
    selected = d;
  }

  const yesterday = $derived.by(() => {
    const counts: Record<string, number> = {};
    for (const r of before?.rows ?? []) {
      if (r.props.planned) continue;
      const k = String(r.props.slot ?? '');
      counts[k] = (counts[k] ?? 0) + 1;
    }
    return counts;
  });

  // ── the add sheet ──────────────────────────────────────────────────────────────────────────────
  let sheet = $state<{
    slot: string | null;
    entry: ObjectMeta | null;
    /** A recipe to open the sheet on: `recipe/<word>` or `nhlbi/<id>`. */
    open?: string;
  } | null>(null);
  const closeSheet = () => (sheet = null);
  /// The sheet opens on the food search with the keyboard up (2026-10-30), raised by this press.
  function addFood(slot: string | null) {
    holdKeyboard();
    sheet = { slot, entry: null };
  }
  $effect(() => {
    // A layer, so Back closes the sheet before it leaves the view (`nav.svelte.ts`).
    if (sheet) nav.openLayer(`log-sheet:${pane.id}`, closeSheet);
    else nav.closeLayer(`log-sheet:${pane.id}`);
  });
  $effect(() => () => nav.closeLayer(`log-sheet:${pane.id}`));

  let seen = untrack(() => addSignal);
  $effect(() => {
    if (addSignal === seen) return;
    seen = addSignal;
    if (def?.add === 'food') sheet = { slot: null, entry: null };
    else if (def?.add === 'body') measuring = def;
    else if (def?.add === 'workout') workout = { set: null };
    else if (def?.add === 'song') addingSong = true;
    else if (def?.add === 'video') addVideo++;
  });

  /** The group's add control in Videos: the screen opens its file picker. */
  let addVideo = $state(0);

  // ── adding a song (`music/AddSong.svelte`; `decisions.md#ui`, 2026-11-13) ──────────────────────
  let addingSong = $state(false);
  $effect(() => {
    if (addingSong) nav.openLayer(`song-sheet:${pane.id}`, () => (addingSong = false));
    else nav.closeLayer(`song-sheet:${pane.id}`);
  });
  $effect(() => () => nav.closeLayer(`song-sheet:${pane.id}`));

  // ── writing down a measurement ─────────────────────────────────────────────────────────────────
  /// The values to write down, as a definition: the view's own, or one value kept in another log.
  let measuring = $state<TotalsDef | null>(null);
  $effect(() => {
    if (measuring) nav.openLayer(`measure-sheet:${pane.id}`, () => (measuring = null));
    else nav.closeLayer(`measure-sheet:${pane.id}`);
  });
  $effect(() => () => nav.closeLayer(`measure-sheet:${pane.id}`));

  // ── every nutrient of the day ──────────────────────────────────────────────────────────────────
  /// The nutrients sheet, open on every value (`all`) or on choosing what Day follows (`choose`).
  let nutrientsOpen = $state<false | 'all' | 'choose'>(false);
  $effect(() => {
    if (nutrientsOpen) nav.openLayer(`nutrients-sheet:${pane.id}`, () => (nutrientsOpen = false));
    else nav.closeLayer(`nutrients-sheet:${pane.id}`);
  });
  $effect(() => () => nav.closeLayer(`nutrients-sheet:${pane.id}`));

  // ── the targets form ───────────────────────────────────────────────────────────────────────────
  let targetsOpen = $state(false);
  $effect(() => {
    if (targetsOpen) nav.openLayer(`targets-sheet:${pane.id}`, () => (targetsOpen = false));
    else nav.closeLayer(`targets-sheet:${pane.id}`);
  });
  $effect(() => () => nav.closeLayer(`targets-sheet:${pane.id}`));

  // ── a line that says what just happened, and takes it back ─────────────────────────────────────
  let toast = $state<{ text: string } | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  function say(text: string) {
    toast = { text };
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = null), 5000);
  }
  async function takeBack() {
    toast = null;
    try {
      await undo();
    } catch (e) {
      failed = String(e);
    }
    await load();
    onsaved();
  }

  /// Counts what was written from this pane's sheets, for a screen that asks for its own days.
  let wrotes = $state(0);
  async function wrote(what?: { removed?: string }) {
    wrotes += 1;
    if (what?.removed) say(`Removed “${what.removed}”`);
    await load();
    onsaved();
  }

  /// One entry out, from the day itself, without opening anything — with Undo in the toast.
  async function removeOne(r: ObjectMeta) {
    const title = r.title ?? 'an entry';
    try {
      await deleteUndoable(r.id, title);
    } catch (e) {
      failed = String(e);
      return;
    }
    await wrote({ removed: title });
  }

  // A recipe's note asked for its ingredients (`trackers.askToOpen`): open the sheet on it, once.
  $effect(() => {
    if (def?.add !== 'food' || !trackers.isAsked()) return;
    const ref = trackers.takeAsked();
    if (ref) sheet = { slot: null, entry: null, open: ref };
  });

  async function copyYesterday(slot: string) {
    if (!def) return;
    const drafts: NoteDraft[] = (before?.rows ?? [])
      .filter((r) => String(r.props.slot ?? '') === slot && !r.props.planned)
      .map((r) => ({
        title: r.title ?? '',
        start: selected,
        props: {
          ...Object.fromEntries(
            Object.entries(r.props).filter(
              (e): e is [string, string | number] =>
                typeof e[1] === 'string' || typeof e[1] === 'number',
            ),
          ),
          // Copied onto a day still to come, it is a plan.
          ...(selected > today ? { planned: 1 } : {}),
        },
      }));
    if (!drafts.length) return;
    const label = def.slots.find((s) => s.value === slot)?.label ?? slot;
    try {
      await createNotesUndoable(drafts, `copied ${label} from the day before`);
      say(`Added ${drafts.length} to ${label}`);
    } catch (e) {
      failed = String(e);
    }
    await wrote();
  }

  /// A planned entry happened: clearing the mark is what puts it in the day's totals.
  /// **An entry of a plan keeps what was planned** (`planned_<key>`, written with the same step;
  /// `training/coach.ts`): an entry with no `plan` link is ticked exactly as before.
  async function confirm(row: ObjectMeta) {
    const on = dayOf(row.start) || selected;
    try {
      await setPropertiesUndoable(
        row.id,
        // Confirmed today, it was had now — unless it was planned for a time, which it keeps.
        {
          ...plannedCopies(row),
          planned: '',
          // A skipped session done after all is done.
          ...(row.props.skipped !== undefined ? { skipped: '' } : {}),
          ...(on === today && !clockOf(row.start) ? { start: `${today}T${nowClock()}` } : {}),
        },
        `confirmed “${row.title ?? 'an entry'}”`,
      );
    } catch (e) {
      failed = String(e);
    }
    await wrote();
  }

  // ── training: add an exercise, change a set, do last time's session again ───────────────────────
  let workout = $state<{
    set: ObjectMeta | null;
    /** An exercise chosen from its card: its name, and the part of the body it trains. */
    preset?: { name: string; region: string };
  } | null>(null);
  $effect(() => {
    if (workout) nav.openLayer(`workout-sheet:${pane.id}`, () => (workout = null));
    else nav.closeLayer(`workout-sheet:${pane.id}`);
  });
  $effect(() => () => nav.closeLayer(`workout-sheet:${pane.id}`));

  /// The sets of the most recent day that has any, planned again for today.
  async function repeatLast() {
    if (!def) return;
    try {
      const back = await logDays(view, addDays(today, -60), addDays(today, -1), true);
      const lastDay = back.days.filter((d) => (d.rows ?? []).some((r) => !r.props.planned)).at(-1);
      const drafts: NoteDraft[] = (lastDay?.rows ?? [])
        // Sets only: an activity is logged when it is done, and has nothing to tick.
        .filter((r) => !r.props.planned && r.props.activity === undefined)
        .map((r) => {
          const { work_g: _work, session: _session, ...keep } = r.props;
          const props = Object.fromEntries(
            Object.entries(keep).filter(
              (e): e is [string, string | number] =>
                typeof e[1] === 'string' || typeof e[1] === 'number',
            ),
          );
          return { title: r.title ?? '', start: selected, props: { ...props, planned: 1 } };
        });
      if (!drafts.length) {
        say('No earlier session to go by');
        return;
      }
      await createNotesUndoable(drafts, 'planned a session from the last one');
    } catch (e) {
      failed = String(e);
    }
    await wrote();
  }

  /// A routine's sets, planned for a day: the one in front, unless the week screen names another.
  async function planRoutine(r: Routine, on: string = selected) {
    const drafts: NoteDraft[] = r.sets.map((s) => {
      const { routine: _routine, ...keep } = s.props;
      const props = Object.fromEntries(
        Object.entries(keep).filter(
          (e): e is [string, string | number] =>
            typeof e[1] === 'string' || typeof e[1] === 'number',
        ),
      );
      return { title: s.title ?? '', start: on, props: { ...props, planned: 1 } };
    });
    if (!drafts.length) {
      say(`“${r.title}” has no sets`);
      return;
    }
    try {
      await createNotesUndoable(drafts, `planned “${r.title}”`);
    } catch (e) {
      failed = String(e);
    }
    await wrote();
  }
  let routineSheet = $state<{ routine: Routine | null } | null>(null);
  $effect(() => {
    if (routineSheet) nav.openLayer(`routine-sheet:${pane.id}`, () => (routineSheet = null));
    else nav.closeLayer(`routine-sheet:${pane.id}`);
  });
  $effect(() => () => nav.closeLayer(`routine-sheet:${pane.id}`));

  async function finishSet(set: ObjectMeta, reps: number, load_g: number) {
    try {
      await setPropertiesUndoable(
        set.id,
        { ...plannedCopies(set), planned: '', work_g: reps * load_g },
        `finished a set of ${set.title ?? 'an exercise'}`,
      );
    } catch (e) {
      failed = String(e);
    }
    await wrote();
  }

  /// A bar in the trend was chosen: go to that day, in the group's day view.
  function openDay(d: string) {
    // Only where the group's first view is this log's own day screen: Food's Day, Health's Diary.
    if (def?.add !== 'food' && def?.add !== 'health') return;
    const first = group?.views[0];
    if (!first || first === view) return;
    carried.give(pane.id, d);
    // **A day chosen from Trends is a step**, not a tab: Back returns to Trends (2026-10-20).
    // Recorded before the view changes, which rewrites the entry on top as a tab would.
    nav.visit({ kind: pane.kind, noteId: pane.noteId ?? null, viewName: first });
    onchange({ viewName: first });
  }
  /// The group's next or previous view, as its tab would open it — a swipe on a touch screen
  /// (`swipe.ts`, 2026-10-29).
  function step(by: 1 | -1) {
    const v = group ? stepped(group.views, wanted, by) : null;
    if (v) onchange({ viewName: v });
  }
  /// **The screens loaded on first sight are ready before a swipe lands on one** (2026-11-04):
  /// otherwise the first visit to each waits for its code as well as its data. Its neighbours'
  /// feeds too (2026-11-05): it is the wait for those that left the name in the middle of the screen.
  let readied = false;
  function ready() {
    if (group) {
      const beside = [stepped(group.views, wanted, -1), stepped(group.views, wanted, 1)];
      onahead?.(beside.flatMap((v) => (v ? [`view:${v}`] : [])));
    }
    if (readied) return;
    readied = true;
    void import('./plan/PlanScreen.svelte');
    void import('./food/MenuScreen.svelte');
    void import('./training/ExercisesScreen.svelte');
    void import('./training/WeekScreen.svelte');
    void import('./training/CoachScreen.svelte');
  }
</script>

<div class="tracker" class:tabbed={tabs}>
  {#if group && group.views.length > 1}
    <div class="tabs" role="group" aria-label={group.name} bind:this={tabsEl}>
      {#each group.views as v (v)}
        <button
          type="button"
          class:on={v === wanted}
          aria-current={v === wanted ? 'page' : undefined}
          onclick={() => onchange({ viewName: v })}>{v}</button
        >
      {/each}
    </div>
  {/if}

  {#if failed}<p class="failed" role="alert">{failed}</p>{/if}

  <div
    class="screen"
    inert={leaving}
    aria-hidden={leaving ? 'true' : undefined}
    use:swipe={{
      enabled: !!group && group.views.length > 1,
      onnext: () => step(1),
      onprev: () => step(-1),
      onbegin: ready,
      key: pane.id,
      next: group ? stepped(group.views, wanted, 1) : null,
      prev: group ? stepped(group.views, wanted, -1) : null,
      shown: pane.viewName ?? undefined,
      order: group?.views,
    }}
  >
    {#if !def}
      <p class="wait slow-only">Loading…</p>
    {:else if def.add === 'health'}
      <HealthScreen
        {def}
        {today}
        start={selected}
        signal={feed}
        {addSignal}
        {onsaved}
        onday={openDay}
        pane={pane.id}
      />
    {:else if def.span === 'plan'}
      {#await import('./plan/PlanScreen.svelte') then { default: PlanScreen }}
        <PlanScreen {def} {today} signal={feed} {onsaved} />
      {/await}
    {:else if def.span === 'menu'}
      {#await import('./food/MenuScreen.svelte') then { default: MenuScreen }}
        <MenuScreen
          {view}
          {def}
          {today}
          signal={[feed, wrotes]}
          onadd={(d, slot) => {
            selected = d;
            addFood(slot);
          }}
          onedit={(entry, d) => {
            selected = d;
            sheet = { slot: null, entry };
          }}
          {onsaved}
        />
      {/await}
    {:else if def.span === 'library'}
      {#await import('./music/MusicScreen.svelte') then { default: MusicScreen }}
        <MusicScreen signal={[feed, wrotes]} {onopen} onadd={() => (addingSong = true)} />
      {/await}
    {:else if def.span === 'videos'}
      {#await import('./video/VideoScreen.svelte') then { default: VideoScreen }}
        <VideoScreen signal={[feed, wrotes]} addSignal={addVideo} {onopen} />
      {/await}
    {:else if def.span === 'cards'}
      {#await import('./training/ExercisesScreen.svelte') then { default: ExercisesScreen }}
        <ExercisesScreen onadd={(card) => (workout = { set: null, preset: card })} />
      {/await}
    {:else if def.span === 'coach' && !dayOpen}
      {#await import('./training/CoachScreen.svelte') then { default: CoachScreen }}
        <CoachScreen
          {today}
          signal={[feed, wrotes]}
          {onsaved}
          ondone={confirm}
          onday={(d) => {
            selected = d;
            day = null;
            dayOpen = true;
          }}
        />
      {/await}
    {:else if def.span === 'week' && !dayOpen}
      {#await import('./training/WeekScreen.svelte') then { default: WeekScreen }}
        <WeekScreen
          {view}
          {def}
          {today}
          {onsaved}
          signal={[feed, wrotes]}
          onday={(d) => {
            selected = d;
            day = null;
            dayOpen = true;
          }}
          onplan={(r, d) => planRoutine(r, d)}
        />
      {/await}
    {:else if def.span === 'range'}
      <Trends
        {def}
        days={range}
        {span}
        onspan={(n) => (span = n)}
        onday={openDay}
        onadd={def.add === 'body' ? () => (measuring = def ?? null) : undefined}
        onmeasure={(m) =>
          def &&
          m.log &&
          (measuring = { ...def, log: m.log, metrics: [{ ...m, role: 'primary' }] })}
      />
    {:else if def.add === 'workout'}
      <SessionScreen
        {def}
        {day}
        {last}
        onfinish={finishSet}
        onadd={() => (workout = { set: null })}
        onedit={(set) => (workout = { set })}
        onrepeat={repeatLast}
        {routines}
        today={selected}
        label={selected === today ? '' : dayLabel(selected)}
        onback={def.span === 'week' || def.span === 'coach' ? () => (dayOpen = false) : undefined}
        ondone={confirm}
        cards={cardNames}
        onhow={(name) => (how = name)}
        onplan={(r) => planRoutine(r)}
        onkeep={() => (routineSheet = { routine: null })}
        onroutine={(routine) => (routineSheet = { routine })}
      />
    {:else}
      {#if def.add === 'food'}
        <!-- **The search comes first** (the owner, 2026-10-29: *"the most used feature"*): one
             press opens the logging sheet on its search with the keyboard up. Which meal is still
             asked there — none is guessed (2026-10-11). -->
        <button type="button" class="find-food" onclick={() => addFood(null)}>
          <Icon name="search" size={16} />
          <span>Search a food to log</span>
        </button>
      {/if}
      <Totals
        {def}
        {day}
        {strip}
        {selected}
        {today}
        {yesterday}
        onday={pick}
        onadd={addFood}
        onedit={(entry) => (sheet = { slot: null, entry })}
        oncopy={copyYesterday}
        ontargets={() => (targetsOpen = true)}
        onconfirm={confirm}
        onremove={removeOne}
        plan={followed}
        {dishes}
        onexample={() => void wrote()}
        onidea={(dish) => (sheet = { slot: null, entry: null, open: dish.ref })}
        {references}
        onnutrients={def.add === 'food' ? () => (nutrientsOpen = 'all') : undefined}
        onchoose={def.add === 'food' ? () => (nutrientsOpen = 'choose') : undefined}
      />
    {/if}
  </div>

  {#if toast}
    <div class="toast" role="status">
      <span>{toast.text}</span>
      <button type="button" onclick={takeBack}>Undo</button>
    </div>
  {/if}

  {#if workout && def}
    {#await import('./training/WorkoutSheet.svelte') then { default: WorkoutSheet }}
      <WorkoutSheet
        {def}
        day={selected}
        set={workout.set}
        preset={workout.preset}
        {last}
        have={day?.rows ?? []}
        onclose={() => (workout = null)}
        onwrote={wrote}
      />
    {/await}
  {/if}

  {#if routineSheet && def}
    {@const which = routineSheet}
    {#await import('./training/RoutineSheet.svelte') then { default: RoutineSheet }}
      <RoutineSheet
        {def}
        routine={which.routine}
        sets={(day?.rows ?? []).filter((r) => r.props.activity === undefined)}
        {routines}
        onclose={() => (routineSheet = null)}
        onwrote={wrote}
      />
    {/await}
  {/if}
  {#if addingSong}
    {#await import('./music/AddSong.svelte') then { default: AddSong }}
      <AddSong onclose={() => (addingSong = false)} onsaved={wrote} />
    {/await}
  {/if}
  {#if measuring}
    {@const what = measuring}
    {#await import('./MeasureSheet.svelte') then { default: MeasureSheet }}
      <MeasureSheet def={what} day={today} onclose={() => (measuring = null)} onsaved={wrote} />
    {/await}
  {/if}

  {#if how}
    {@const name = how}
    {#await import('./training/ExercisesScreen.svelte') then { default: ExercisesScreen }}
      <div class="over" role="dialog" aria-modal="true" aria-label="how it is done">
        <button type="button" class="shut" onclick={() => (how = null)} aria-label="close">
          Back to the session
        </button>
        <ExercisesScreen show={name} onadd={() => (how = null)} adding={false} />
      </div>
    {/await}
  {/if}
  {#if nutrientsOpen}
    {#await import('./food/NutrientsSheet.svelte') then { default: NutrientsSheet }}
      <NutrientsSheet
        {view}
        day={selected}
        choose={nutrientsOpen === 'choose'}
        onclose={() => (nutrientsOpen = false)}
      />
    {/await}
  {/if}
  {#if targetsOpen && def}
    {#await import('./TargetsSheet.svelte') then { default: TargetsSheet }}
      <TargetsSheet
        {def}
        name={group?.name ?? view}
        current={day?.targets ?? {}}
        {today}
        onclose={() => (targetsOpen = false)}
        onsaved={wrote}
      />
    {/await}
  {/if}

  {#if sheet && def}
    {#await import('./food/LogSheet.svelte') then { default: LogSheet }}
      <LogSheet
        {view}
        {def}
        day={selected}
        slot={sheet.slot}
        entry={sheet.entry}
        open={sheet.open}
        onclose={closeSheet}
        onwrote={wrote}
        onopennote={onopen
          ? (id) => {
              closeSheet();
              onopen(id);
            }
          : undefined}
      />
    {/await}
  {/if}
</div>

<style>
  .find-food {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    min-height: 2.75rem;
    margin: 0 0 var(--space-2);
    padding: 0 var(--space-3);
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface);
    color: var(--text-muted);
    font: inherit;
    text-align: left;
    cursor: text;
  }
  .find-food:hover {
    border-color: var(--accent);
  }
  .tracker {
    position: relative;
    height: 100%;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .screen {
    flex: 1;
    min-height: 0;
  }
  /* The group's views, on every width: a phone's bar is the app's own
     (`decisions.md#ui`, 2026-10-12), so this is where one steps from Day to Trends. */
  /* A card opened from a session: over the whole pane, the session untouched beneath. */
  .over {
    position: absolute;
    inset: 0;
    z-index: 5;
    display: flex;
    flex-direction: column;
    background: var(--bg, var(--surface));
  }
  .over > :global(.cards) {
    flex: 1;
    min-height: 0;
  }
  .shut {
    align-self: flex-start;
    min-height: 2.75rem;
    margin: var(--space-2) var(--space-3) 0;
    padding: 0 var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .tabs {
    display: flex;
    align-self: center;
    max-width: calc(100% - 2 * var(--space-2));
    overflow-x: auto;
    scrollbar-width: none;
    flex: none;
    margin-top: var(--space-2);
    padding: 2px;
    border-radius: var(--radius-pill);
    background: var(--surface-hover);
  }
  .tabs button {
    flex: none;
    min-height: 2.25rem;
    padding: 0 var(--space-4);
    border: 0;
    border-radius: var(--radius-pill);
    background: none;
    color: var(--text-muted);
    font: inherit;
    cursor: pointer;
    transition:
      background-color 160ms linear,
      color 160ms linear;
  }
  .tabs button.on {
    background: var(--surface-elevated);
    color: var(--text);
    box-shadow: var(--shadow-sm);
  }
  .failed {
    margin: var(--space-2) var(--space-3) 0;
    font-size: var(--text-sm);
    color: var(--danger-fg);
  }
  .wait {
    padding: var(--space-4);
    color: var(--text-muted);
  }
  .toast {
    position: absolute;
    left: 50%;
    bottom: var(--space-4);
    transform: translateX(-50%);
    max-width: calc(100% - 2 * var(--space-3));
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-2) var(--space-2) var(--space-4);
    border-radius: var(--radius-pill);
    background: var(--text);
    color: var(--bg);
    box-shadow: var(--shadow-md);
    font-size: var(--text-sm);
    animation: toast-in var(--dur-med) var(--ease);
  }
  .toast button {
    min-height: 2.25rem;
    padding: 0 var(--space-3);
    border: 0;
    border-radius: var(--radius-pill);
    background: none;
    color: inherit;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  @keyframes toast-in {
    from {
      opacity: 0;
      transform: translate(-50%, 0.5rem);
    }
  }
</style>
