<script lang="ts">
  import { calledOff } from '../lib/calledOff';
  import { urgency, urgencyOf, relativeDue, urgencyLabel, URGENCY_ORDER } from '../lib/urgency';
  import { dayOf, formatStamp, parseStamp, timeRange } from '../lib/stamp';
  import { appZone, timeZoneOf } from '../lib/appTime';
  import VaultBadge from '../lib/VaultBadge.svelte';
  import EditedBy from '../lib/EditedBy.svelte';
  import { lastEditFor } from '../lib/activity.svelte';
  import type { ObjectMeta } from '../lib/types';
  import EmptyState from '../lib/EmptyState.svelte';

  // The closest-deadline view. Cards arrive already filtered (dated, open) and
  // sorted (soonest first) by the query layer; this renderer only paints the
  // derived urgency and flags hard deadlines. No status literal appears here.
  let { cards, onopen }: { cards: ObjectMeta[]; onopen: (id: string) => void } = $props();

  // **The clock leads the row, with its zone** (the owner, 2026-12-15: a day with several tasks did
  // not say at a glance at which time, or in which zone). A row reads its due time — or, when the
  // note starts and ends on one day, its window — in a column of its own, so a day's times line up
  // down the list, and every time carries the offset of the app's clock it is shown on.
  function rowTime(c: ObjectMeta): { time: string; zone: string } {
    const sameDay = !!c.start && dayOf(c.start) === dayOf(c.due);
    const time = sameDay ? timeRange(c.start, c.due) : (parseStamp(c.due)?.time ?? '');
    return { time, zone: time ? timeZoneOf(sameDay ? c.start : null, c.due) : '' };
  }

  // Group into urgency bands (Things-style "Overdue / This week / Later"). The
  // incoming sort is preserved within each band; empty bands are dropped. Labels
  // come from urgency.ts so no scheduling literal lives in this renderer.
  let groups = $derived(
    URGENCY_ORDER.map((u) => ({
      u,
      label: urgencyLabel(u),
      // A meeting or a plan whose end has passed is over, not overdue (`urgencyOf`).
      items: cards.filter((c) => urgencyOf(c) === u),
    })).filter((g) => g.items.length > 0),
  );
</script>

<div class="agenda">
  {#if cards.length === 0}
    <EmptyState
      icon="calendar"
      title="Nothing on the horizon"
      hint="Give a note a date and it appears here, sorted by how soon it is."
    />
  {:else}
    <div class="list">
      {#each groups as group (group.u)}
        <section class="band" data-urgency={group.u}>
          <h3 class="section">
            <span class="section-dot" aria-hidden="true"></span>
            {group.label}
            <span class="section-count">{group.items.length}</span>
          </h3>
          {#each group.items as card (card.id)}
            {@const t = rowTime(card)}
            <button
              class="row"
              class:called-off={calledOff(card)}
              data-urgency={urgency(card.due)}
              onclick={() => onopen(card.id)}
            >
              <span class="marker" aria-hidden="true"></span>
              <span class="clock" title={t.time ? `${t.time} ${t.zone} (${appZone()})` : undefined}>
                {#if t.time}
                  <span class="time">{t.time}</span>
                  <span class="zone">{t.zone}</span>
                {/if}
              </span>
              <span class="what">
                <span class="title">{card.title ?? card.preview ?? card.id}</span>
                {#if card.vault || card.tags.length}
                  <span class="tags">
                    <VaultBadge vault={card.vault} />
                    <EditedBy edit={lastEditFor(card.id)} />
                    {#each card.tags as tag (tag)}<span class="tag">{tag}</span>{/each}
                  </span>
                {/if}
              </span>
              <span class="when">
                {#if card.hard}<span class="hard" title="hard deadline">◆</span>{/if}
                <span class="date">{formatStamp(dayOf(card.due))}</span>
                <span class="rel">{relativeDue(card.due)}</span>
              </span>
            </button>
          {/each}
        </section>
      {/each}
    </div>
  {/if}
</div>

<style>
  .agenda {
    height: 100%;
    overflow-y: auto;
    padding: var(--space-4);
    box-sizing: border-box;
  }
  .list {
    margin: 0 auto;
    max-width: 46rem;
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
  }
  .band {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }
  /* Sticky urgency header; its dot/label color inherits [data-urgency]. */
  .section {
    position: sticky;
    top: calc(var(--space-4) * -1);
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin: 0 0 var(--space-1);
    padding: var(--space-1) var(--space-1);
    font-size: var(--text-xs);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--urgency, var(--text-muted));
    background: var(--bg);
  }
  .section-dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    background: var(--urgency, var(--text-muted));
  }
  .section-count {
    color: var(--text-subtle);
    font-weight: 500;
  }
  .row {
    display: grid;
    grid-template-columns: auto 5.6rem 1fr auto;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);
    background: var(--surface-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    cursor: pointer;
    text-align: left;
    font: inherit;
    color: inherit;
    width: 100%;
    transition:
      border-color var(--dur-fast) var(--ease),
      box-shadow var(--dur-fast) var(--ease);
  }
  .row + .row {
    margin-top: var(--space-1);
  }
  .row:hover {
    border-color: var(--accent);
    box-shadow: var(--shadow-sm);
  }
  /* The urgency dot is colored by [data-urgency] in the theme (app.css). */
  .marker {
    width: 0.6rem;
    height: 0.6rem;
    border-radius: 50%;
    background: var(--urgency, var(--text-muted));
  }
  /* The time column: fixed width so a day's times align; the time bold, its zone beneath. Empty
     for an all-day note, which keeps its place in the column rather than shifting its title. */
  .clock {
    display: flex;
    flex-direction: column;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    line-height: 1.2;
  }
  .time {
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--text);
  }
  .zone {
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .called-off .time {
    text-decoration: line-through;
  }
  .what {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }
  .title {
    color: var(--text);
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }
  /* A meeting called off stays in its place, struck through: the date reads as the one that did not
     happen. Its tag chip says so in words too. */
  .called-off .title,
  .called-off .date {
    text-decoration: line-through;
  }
  .called-off {
    opacity: 0.6;
  }
  .tags {
    display: flex;
    gap: var(--space-1);
    flex-wrap: wrap;
  }
  .tag {
    font-size: var(--text-xs);
    padding: 0.02rem 0.35rem;
    border-radius: var(--radius-pill);
    background: var(--tag-bg);
    color: var(--tag-fg);
  }
  .when {
    display: grid;
    grid-template-columns: auto auto;
    column-gap: var(--space-1);
    justify-items: end;
    align-items: baseline;
    white-space: nowrap;
  }
  .when .date {
    grid-column: 2;
  }
  .when .rel {
    grid-column: 1 / 3;
  }
  .hard {
    color: var(--due-hard-fg);
    font-size: 0.7rem;
  }
  .date {
    font-size: var(--text-sm);
    color: var(--text);
  }
  .rel {
    font-size: var(--text-xs);
    color: var(--text-muted);
    text-align: right;
  }
</style>
