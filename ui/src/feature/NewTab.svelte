<script lang="ts">
  import { searchName } from '../lib/privacy.svelte';
  // **A new tab suggests** (`decisions.md` 2026-11-17, *one frame*; Teams' add-a-tab, Vivaldi's Speed
  // Dial): the features as large buttons, a new note, and one field. Choosing fills this tab.
  // **The field is the one box** (`FindNotes`, 2026-12-07): it finds your notes as well as taking a web
  // address or a search, so the side opened beside a web page (Alt+Shift+B, `formicaria.cfg`) can
  // open a note in a few keys. Enter acts on the row drawn as chosen, as in every other box.
  import Icon from '../lib/Icon.svelte';
  import { FEATURES } from '../lib/features';
  import * as ipc from '../lib/ipc';
  import FindNotes from './FindNotes.svelte';
  import { inSide } from '../lib/side';

  let { go = (url: string) => location.assign(url) }: { go?: (url: string) => void } = $props();
  // **Enter searches the web on a new tab** (the owner, 2026-12-08: *"I would like to have simple
  // enter and not ctrl+enter as the command to search online"*); ↓ then Enter, or a click, opens a
  // note. The panel beside the pages (`/f/new?side`, `formicaria.cfg`) is for finding a note, so
  // there Enter opens the top note, as in every other box, and a web address gets a tab.
  const side = inSide();

  async function newNote() {
    const [made] = await ipc.createNotes([{ title: '', body: '', tags: [], start: '', props: {} }]);
    if (made) go(`/f/note/${made.id}`);
  }
</script>

<div class="new-tab">
  <div class="one-box">
    <FindNotes
      inline
      page
      autofocus
      webFirst={!side}
      label="a note, a web address or a search"
      placeholder={`A note, an address, or a ${searchName()} search`}
      onopen={(id) => go(`/f/note/${id}`)}
      onweb={side ? (url) => void window.open(url, '_blank', 'noopener') : go}
    />
  </div>
  <ul class="features" aria-label="features">
    <li>
      <button type="button" onclick={() => void newNote()}
        ><Icon name="plus" size={22} /><span>New note</span></button
      >
    </li>
    <!-- **The shell's places** (P2b/P2c): Home and Today, before the sections. -->
    <li>
      <button type="button" onclick={() => go('/f/home')}
        ><Icon name="home" size={22} /><span>Home</span></button
      >
    </li>
    <li>
      <button type="button" onclick={() => go('/f/today')}
        ><Icon name="sun" size={22} /><span>Journal</span></button
      >
    </li>
    {#each FEATURES as f (f.key)}
      <li>
        <button type="button" onclick={() => go(f.url)}
          ><Icon name={f.icon} size={22} /><span>{f.label}</span></button
        >
      </li>
    {/each}
  </ul>
</div>

<style>
  .new-tab {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-3);
    padding: 10vh var(--space-3) var(--space-3);
    overflow: auto;
    height: 100%;
    box-sizing: border-box;
  }
  .one-box {
    width: min(36rem, 100%);
  }
  .features {
    list-style: none;
    margin: var(--space-3) 0 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
    gap: var(--space-2);
    width: min(40rem, 100%);
  }
  .features button {
    width: 100%;
    min-height: 5.5rem;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-1);
    border-radius: 12px;
  }
</style>
