# Known issues, gaps & traps — what is *not* working

Honest status of rough edges, deferred work, and things that will bite you.
Keep this current: when you fix something, delete its entry; when you hit a new
trap, add one. Newest concerns first within each section.

## Six formicaria pages may use up the browser's connections to the server (2026-12-21)

Not seen yet; read off the code and Firefox's defaults. Every formicaria page in a browser holds one
open connection for `/api/changes` (`ipc.listenChanges`, one per page since 2026-11-22), and Firefox
allows six connections to one server (`network.http.max-persistent-connections-per-server`). With six
formicaria pages open (tabs and the panel beside counted), every other request to the server would
wait until one closes: the app would stand still. Fix when confirmed: one stream for the whole
browser (one page listens and tells the others), not a raised limit. A check: seven formicaria tabs,
and a note opened in the seventh.

## A PDF on the phone: nothing shows while it downloads (2026-12-15)

A tapped PDF is fetched whole before Android's chooser opens (`MainActivity.kt` `openPdf`), and
nothing on screen says so. On a slow day an arXiv paper of 5.8 MB took **61 s** in the emulator
(over 30 s to the computer alone), during which the page looks dead. `phone-media-check` waited 40 s
and failed twice on that; it now waits up to 120 s and prints how long the hand-off took
(`decisions.md` 2026-12-15, later), on a small paper since 2026-12-18 (the 5.8 MB one took 100 s to the
computer alone on a slow line). Not fixed: a progress line (or handing the address to the PDF
app at once) is the change to make.

## Highlights: limits (2026-11-29)

- **A PDF's highlight is not drawn inside the PDF.** It is a line in the PDF's note; following its
  link opens Firefox's viewer on the page with the words found (`#page`, `#search`). Drawing in the
  PDF needs fm's own reader (`papers-plan.md`, deferred).
- **A scanned PDF has no text**, so its highlights have no page (the link opens the PDF and searches
  for the words, which a scan cannot answer either).
- **The phone highlights in notes only.** Its PDFs open in the phone's PDF app and its web pages in
  formicaria's page, neither of which offers Highlight yet.
- **A page's highlight is found in its kept copy by the words**, the words just before the selection
  telling repeated ones apart. A copy that dropped or reworded the passage (Readability's cleanup)
  is refused, and the bubble says to mark it in the note.
- **The arrival mark needs CSS Custom Highlights.** Where an engine lacks them (an old Android
  WebView), a quote's link scrolls to the words without marking them.
- **A highlight in a note is found by its words.** When the read view shows the words a different
  number of times than the text holds them (an embedded note, a chip's title), Highlight refuses rather
  than guess; the person types `==` instead. The same rule makes Remove refuse when the marks and the
  text disagree.
- **Highlights are found by scanning bodies**, like `backlinks`: once per `((`, O(notes). Fine at
  10k notes; an index would be the next step past that.

## `browser-check`'s sites: two flaky ones (2026-11-28)

- **`http.badssl.com` sometimes times out** (`netTimeout`) from this network.
- **`incomplete-chain.badssl.com` depends on timing.** Firefox repairs it with intermediates it
  fetches by itself after a fresh profile starts. On 2026-11-28 formicaria showed the warning once
  while Firefox showed the page; the next run showed the warning in both.
- Either one failing alone: run `FM_CHECK_ONLY=sites` again before suspecting the kit. A failure
  that repeats, or that hits another site, is real.

## 🔥 and *Kept signed in*: limits (2026-11-28)

- **The phone keeps a site's cookies for its own address, `www.` and `http://`.** They are read with
  `getCookieInfo` for those three and put back. A cookie scoped to another subdomain, or to a path
  other than `/`, is not read, so it is forgotten. A WebView too old for `GET_COOKIE_INFO` keeps
  the kept sites' stored data but not their cookies.
- **On a computer, keeping any part of a site keeps the whole site** (Firefox clears by base domain).
- **The phone wipes a site's stored data only if a page or frame of it was opened since 0.63.7**
  (the hosts are remembered from then on). Stored data left before the update outlives 🔥. On the phone, a kept site also spares names
  sharing its last two labels (`a.co.uk` spares `b.co.uk`), which errs on keeping.
- **The phone forgets on return, not while away**: after five minutes away the data sits on the phone
  until the app comes back or starts again.
- **Forget when closing on a computer needs an ordinary closing.** A browser that was killed does it
  at its next start, but a restored session from such a kill may show its web tabs for a moment
  before they close.

## Fitness → Coach: what is not verified or not built (2026-11-20)

`crates/fm-app/src/coach.rs`, `ui/src/lib/training/Coach*.svelte`; Spec K steps K1–K4 and K7.

- **Untried on a device.** The phone layout (the week's rows, the month grid of seven narrow
  columns, the bar of four Fitness tabs) is tested only in jsdom; **dragging a session works only
  with a mouse** (HTML drag and drop) — on a touch screen a session is moved with its date.
- **A strength session is planned as one activity entry**, not one planned set per set (Spec K.3):
  assembled plans carry no sets or loads to plan. Its sets are added on the day.
- **Undoing a watch match** puts the values, the text and the imported entry back, but the planned
  entry keeps the watch file in its `assets` list (the imported entry names it too). Redo is
  refused if the planned entry was ticked in between.
- **Matching** reads activities only (`counts_as` on the same day); a watch's strength *sets* are
  not matched to planned sets (S.5's `exercise` rule). A session matched to nothing is listed only
  when a day is asked for, so the Coach shows only the ambiguous ones.
- **A skipped session stays `planned`** with `skipped: 1`, so the Week's day still offers to tick it.
- **The register rows of the four plans rest on abstracts** (`sources-2026-10-11.md` §6, *The
  Coach's plans*); no full paper was read. `check-references` has not been run on the new links.

## The phone's watch files and workouts out: not tried on a device (2026-11-20)

The share menu's `.fit`, the granted folder (`MainActivity.kt`'s `WatchShell`, wired by
`ci/android-inject-service.sh`), `import_fit_files`, and `workout_fit` with *Save .fit file* / *Send
to watch app*. Tested in Rust (`crates/fm-app/tests/import_fit.rs` I1, `fit_write_tests.rs` T18,
`workout.rs`) and in jsdom with a fake shell (`ui/src/App.watchPhone.test.ts`) only.

- **No device run.** Neither the share filter, nor the folder grant (`ACTION_OPEN_DOCUMENT_TREE`,
  persisted read permission), nor the listing on resume, nor *Save as* / the share sheet has run on
  a phone or an emulator. The device checklist of the coach plan's P2.6 is open: the grant survives a
  reboot; a revoked grant is shown as *no longer readable*; a growing file waits; a folder on
  removable storage; the Kotlin compiles (nothing in `pixi run ci` compiles it).
- **E0, E1, E-cal not run** (coach plan §4.3): no real watch file has been read; no workout file
  written here has been installed by Gadgetbridge or followed on a watch; whether a watch's
  *calendar* can be filled without the maker's cloud is unknown — the app says *Workouts list, not
  calendar*. GB's install handler wants a FIT whose header and `file_id` it accepts: ours is
  type 5, manufacturer `development` (255), product 0, unverified against GB.
- **Share is offered for `application/octet-stream`, `application/vnd.ant.fit` and
  `application/fit`**, not `*/*`: an app that shares a `.fit` under another type will not list
  formicaria. Any other octet-stream file is refused with a sentence after the name check.
- **The folder is read one level of subfolders deep**, at most 5000 files a look; files taken are
  remembered by document id, size and time (the last 20 000) in the app's preferences — a file
  edited in place is taken again (and then known by its identity, so nothing is written twice).
- **Gadgetbridge set up and asked from Settings** (`decisions.md` 2026-11-20 (night)): *Sync now*
  is untried with a real Gadgetbridge and watch. It needs the person's switch in Gadgetbridge's
  Intent API, and Gadgetbridge says nothing back when a request is refused, so the app can only say
  *if nothing comes, check the switch*. Gadgetbridge's end-of-sync announcement is not heard (no
  receiver, Play Protect): after *Sync now* the folder is looked at 30 s, 90 s and 3 min later, so
  a sync longer than that waits for the next opening or return to the app.
- **Steps are read from the body's lines with a small grammar** (`workout.rs`): `N x`, minutes /
  seconds / hours, km / m, reps, kg, `a-b bpm`, `m:ss/km` (or `/mi`, `/100 m`), `km/h`. Anything
  else is words on an open step. A strength step carries no FIT exercise category or name.

## Watch files (FIT): what is not verified yet (2026-11-20)

`fit_preview` / `import_fit` (`crates/fm-app/src/watch.rs`, decoder `crates/fm-core/src/fit.rs`) are
tested on **synthetic files only**, written by the test-only writer `fit_synth.rs`.

- **No real watch file has been read.** That `rustyfit` 0.11 decodes a real watch's `length` (swim),
  `set` (strength) and `workout_rpe` as it decodes the synthetic ones is the coach plan's experiment
  E0 — run locally on real files, never committed. T4b (a second decoder's numbers pinned as data)
  is not written yet.
- **The watch's estimates read are only the documented ones**: training effect (×10), anaerobic
  effect (×10), calories. VO2max and recovery time are not in the public profile and are not read.
- **`day` uses the watch's offset at the end of the activity.** A session crossing midnight on the
  night a zone changes its clock *at* midnight would land an hour off; no such case is tested.
- **A file with no `activity` message** (no watch offset) gets the app's clock's date and the
  quality word `day_by_this_clock`.
- **A merge proposal is a sentence in the report**, nothing more: there is no command to merge, and
  a held-back file is proposed again on every run until it is removed from the folder.
- **Multisport files** become one entry per session (keys `fit:…`, `fit:…:2`, …); untested beyond
  one session.

## The usage diary: what it does not see yet (2026-11-20)

- **macOS and Windows are not sampled**: memory and processor come from `/proc` (Linux, Android).
  Starts, ends, commands, pages and errors are kept everywhere.
- **The phone's pages are not in its memory figure**: Android's WebView draws pages in its own
  sandboxed processes, which the app cannot read; the figure is the app's own process.
- **A phone's diary is in the vault's history for good**: once committed, *Delete it* removes the
  phone's copy, not the lines already synced (a line every five minutes the app is open, a few
  hundred bytes each).
- **A run's end on a phone is the next start's guess**: Android stops apps without a word, so every
  phone run "ended without saying".

## Ad blocking on a computer: what the measurement did not settle (2026-11-19)

uBlock Origin Lite was installed in two of the three measured starts (+1.2 %, +5.9 % memory against
Firefox); the first start's had not finished installing from addons.mozilla.org by the measure, the
cause the every-start check of the switches' extensions (`formicaria.cfg`, `addonsChecked`) now
repairs on the next start. Not yet seen: a long day's memory with it, and how much less it blocks than
full uBlock Origin on the hardest sites. **YouTube's consent page** ("Before you continue") stood in a
fresh test profile of `usability-check`'s *what a person sees*: not yet known whether Firefox's cookie
banner rules had not loaded yet or do not cover it.

**A new browser profile's first minute protects less**: Firefox reads its tracker lists from
Mozilla's list service after the first start, and uBlock Origin Lite installs from addons.mozilla.org
then too. Until they arrive, trackers on a page can load (seen in `usability-check`, 2026-11-19,
release 0.57.0's gate). Afterwards every start has both. Not repaired: it would mean shipping the
lists in the kit. Measured 2026-12-18 on fresh profiles: the lists after 8 to 177 s; on a slow line
(70 KB/s) the ad blocker, 10 MB, was not there after 5 minutes. Nothing says so on screen. Both are also
fetched by the policy and by `formicaria.cfg` at once, so a first start downloads the ad blocker twice.

## A kit change is not live until the kit is refreshed — and a check must start over the old one (2026-11-19)

The browser's kit (`browser/kit/`) is compiled into `fm-serve` but lives in the browser's folder; a
new formicaria with an old kit applied shows the **old** browser (0.55.0: Settings nowhere). Every
start refreshes it before opening (`browser::launch`); `usability-check`'s *someone who just
updated* is the guard. **Trap:** a fresh-profile check (`browser-check`, the other personas) applies
the new kit to a new folder and can never see this; and never remove a fallback (the page's own
link) before its replacement is proven live through the update path.

## The phone's release build is not its debug build — test the one people get (2026-11-18)

**Trap, sprung in 0.54.0.** The release APK is shrunk and renamed by R8 (`isMinifyEnabled = true`);
the debug APK is not. A library that finds classes by name breaks only in the release build. Save
media on every phone failed at its first step with *"ExceptionInInitializerError … class i3.a is not a
concrete class"*: youtubedl-android unpacks Python and yt-dlp with Apache Commons Compress, which looks
its zip helpers up by name. `phone-media-check` had passed every case on the debug build.

- **Keep rules** for Save media's tools are written by `ci/android-inject-service.sh`
  (`gen/android/app/proguard-media.pro`: youtubedl-android, Commons Compress, Commons IO, Jackson; shrunk, Commons IO broke the yt-dlp update too). A new Android
  library that uses reflection needs its rule there.
- **`phone-media-check` builds the release** (`pixi run -e android android-apk-check`: `android-release.sh`
  for x86_64, unsigned, with `tauri/devtools` so the WebView can be driven; signed with a key made for
  the check). `FM_PHONE_BUILD=debug` for the old way. The release refuses plain http, so the clip served
  from this computer runs on debug only; YouTube's own videos cover the joining of picture and sound.
- **YouTube, the sound as MP3, failed once in three full runs** (2026-11-18), right after the YouTube
  video case, saying *"This site changed how it serves media"*; alone, and in the next full run, it
  passed. Probably YouTube refusing a quick second fetch from one address. The check now reports
  yt-dlp's own words on a failure, and counts only a note the Save made (it had matched an earlier
  case's note by name).
- **Not explained:** the arm64 release APK installed in the x86_64 emulator (Android's arm64
  translation) stayed on *"Still opening your vaults"* with its threads idle. A phone opens it; the
  emulator's translation is suspected, not proven.
- **The phone's yt-dlp had never updated itself**, on any build: Commons IO asks the thread's context
  class loader, which Android leaves null on a plain thread (`MediaRun.freshen` now sets the app's).
  Every phone kept the APK's yt-dlp (2025.11.12). The outcome is now logged (`yt-dlp update: …` /
  `yt-dlp not updated: …`) and `phone-media-check` fails on a fault in the app's code. The update asks
  GitHub's API unsigned (60 requests an hour per address), so a refusal there is said, not failed;
  whether to pin it is `outstanding.md` §2.01.

## formicaria's browser — what is not yet known or done (2026-11-15, 0.33.1)

- **Measured, headless, by `pixi run browser-check`** (the release gate), against the same ESR
  unmodified: memory **+6.4 %**, start unchanged, the window titled formicaria, the formicaria tab
  pinned, policies in force, Sync available. **Not yet looked at by a person in a window**: the colours,
  the pinned tab's mark, the formicaria button's icon, split view with the formicaria tab.
- **A security point release swapped in at a start** (`browser_kit::prepare` → `swap_in_prepared`)
  is unit-tested and uses the same `acquire` as setup, but no real 153.x → 153.(x+1) update has
  happened yet. The first one will.
- **Applying a new kit to an existing browser** (0.31–0.32 users, or any formicaria update) is prepared
  by the long-running server at its start (and every 6 h), swapped in at once when the browser is
  closed; when it is open, a banner asks for a restart. **In 0.33.0 this never happened** when the old
  browser was already open: the preparation ran in the short-lived second `fm-serve`, which exits at
  once and took the thread with it (fixed in 0.33.1; a cross-process `prepare.lock` keeps two from
  downloading into one folder).
- **Without `gpgv`** on the computer, only the ESR this release pinned can be installed (by its pinned
  sum); security point releases wait for the next formicaria release.
- **Disk**: the live copy, a prepared one and the previous one can coexist briefly (~3 × 320 MB).
- **The profile survives updates; going back across a major ESR does not keep it usable** (2026-11-24).
  The sign-in to a Mozilla account, saved logins and their keys are in `<browser>/profile`, beside the
  program: a browser update swaps `firefox/` and a kit update rewrites files inside it, and neither
  touches the profile (`browser_kit.rs` tests, byte for byte); the app's own update and *Go back*
  replace the app's folder, not the browser's. The privacy switches clear nothing on close. **The
  gap:** going back to a formicaria release pinned to an *older ESR major* (none yet: every release
  so far is 153) installs that older Firefox, and Firefox refuses a profile a newer major has
  opened: it offers a new profile, and the old one stays on disk, unopened. Before the first major
  change, keep the newer Firefox when the pin's major is older. Sync itself is the person's way back
  either way: signing in again brings bookmarks, logins and history from Mozilla's servers.
- **Linux only.** Windows and macOS (an installer to unpack; a Mac re-sign after changing the app)
  are not written.
- **English only**: the kit renames `en-US`; formicaria downloads the en-US ESR.
- **The modern name strings are swapped inside Firefox's packed interface** (one file; every other
  entry copied raw), because Firefox's text registry would not let a startup script put formicaria's
  first (research §15b). A future ESR that moves `localization/en-US/branding/brand.ftl` fails the
  kit loudly (the swap refuses) and the previous copy stays.
- **A GET carrying no `Origin` is still accepted on loopback** (blob reads by content address); as
  before, not widened.
- **Not built yet, on purpose** (2026-11-16): the phone's half of *Bring in* (its browser, R2, and a
  device for G0); Gadgetbridge as a source (needs a watch's files; `training-coach-plan` P1); Myrme's
  per-source switches (in Myrme's repository). *Ask Myrme what matters here* uses the existing
  discussion → proposal path, so it writes nothing without the person's acceptance.
- **Kinds (0.41)**: a note's kind is recognised from its markers (`kinds.rs`); a note carrying two
  (a recipe tagged `web`) is the first in the table's order. Data listed before 0.41 carries no
  `kind_key`; the UI falls back to its old guess for it.
- **The phone's Bring in (0.39)**: the shell's Kotlin for text and `PROCESS_TEXT` was not compiled
  on the development machine (no Android SDK there); the release build compiles it. A selection
  from another app carries no address, so it says *shared from another app*; Share usually adds the
  page's address. GeckoView (formicaria's browser on the phone) is not built: APK budget and G0.
- **Pages on the phone (0.43)**: the shell draws each page's WebView *above* the app, over the item's
  box; the app hides it whenever a dialog or a menu is up (`PageItem`), so an app overlay that is
  neither (a toast, a popover without a role) is covered by the page. Pages are the system WebView:
  no add-on, no tracking protection beyond Android's, no pinch-to-select tool; ⇥ takes the selection
  or the page. Not tried on a device before release; the Kotlin compiles with the pinned SDK.
- **Snip (0.36)**: the area's blocks are those at least half inside it, so a paragraph cut in half by
  the edge comes whole or not at all; a picture of the area is the visible view only (no scrolling
  while snipping); synthetic Ctrl+Shift events drive the gate's test, the real drag is by hand.
- **Bring in (0.35)**: the chip's script runs on every web page's top frame (not in frames: a
  selection inside an embedded frame is brought in only by right-click or Alt+Shift+A). Pick's widen
  and narrow use the wheel; no touch version until the phone. An image the page made itself (a
  `blob:` address) comes as a link. *Undo* and the alternatives find what came in by its text, so
  after the person edits it they say so rather than guess.
- **The add-on's background page is persistent**, a few MB; measured within the budget by
  `browser-check`.
- **Feature pages (0.47)**: each holds its own copy of the parts it shows; an extra one is held to
  20 MB by `browser-check`. The note in front is the note tab looked at last (the add-on watches tab
  changes); a note that was never looked at in a tab is not offered as the note in front. *Ask Myrme
  what matters here* still needs the app's bridge, which feature pages do not use: it says formicaria
  is not open.
- **"This page is in your notes" scans the vault** (like `backlinks`) when a tab is shown or loads; fine
  at thousands of notes, not indexed.
- **The phone (G0/R2)** needs a device to measure; not started.

## A swipe between views — what is left (2026-11-05)

- **Not seen on a phone.** Driven with real touch input in a phone-sized Chromium, slowed, which says
  what each frame draws and not how it feels. A slow phone's frame rate is not known.
- **The gap shows the next view's name, not the view** (`decisions.md#ui`, 2026-11-04).
- **A heavy view's first draw still stops everything, the name in mid-screen.** Agenda to a Board of
  1,500 cards froze for about 0.7 s at normal CPU and 2.4 s at 4x slower, before and after the
  2026-11-05 fix: it is the drawing, not a wait for data. Smaller boards cost in proportion, presumably;
  only this size was measured. Drawing a board's cards as they come into view is what would fix it.
- **The very first swipe to a view on a slow phone can still wait for its feed**, read from the first
  touch: up to 180 ms still in a quick flick at 6x slower with 600 ms per answer.
- **A view's own data still arrives after the view does.** Diet says *Loading…* for a moment, as it did
  before; Day and Trends fill in.
- **While a Library or Tasks view is held, the keyboard can still reach it**: a press cannot, but only
  a tracker's is `inert`, since a pane's tabs live in the same element as its content.

## References on screen — what is left (2026-11-04)

- **Vitamin A stays a mismatch, stated in a note**: the list keeps one figure per food, which cannot
  be turned into EFSA's measure.
- **A bar stops at full** when past a reference; the figure beside it still says how far past.
- **A target taken from a diet does not link from the bar on Day**; its card has the sources.
- **PDF links were not opened on a phone**, so landing on the page is not verified on Android.

## Shelves, tutorials and the assistant's app — limits (2026-10-18)

- **A book cannot be dragged on a touch screen.** `Shelf.svelte` uses the same HTML5 drag as the
  Board, which never fires on touch; the Board has a card menu as its touch stand-in, the shelf has
  none yet. On a phone a book moves by its `shelf` in the note's details — the same on every device,
  but the drag is a mouse extra. A stand-in (a menu on the book) is the next step.
- **An assistant from a build before 2026-10-18 must be stopped by hand once** — it does not know
  `--serve-instance` and still treats any app on :8765 as its own. Stop it by its pid (`ss -ltnp`).
- **A tutorial deleted before a second device's own new notebook is joined can come back once**
  (the other device's identical copy merges in). Delete it again; it stays deleted.
- **A message's "edited by" is always empty**: `resolve_touches` skips messages, so `EditedBy` under
  a reply shows nothing. Found by the 2026-10-18 audit, not fixed.
- **None of it has run on the phone yet** — the shelves, the seeded tutorials on a fresh install,
  *Put the tutorials back*.

## Pictures on the phone — the camera (2026-10-18)

- **The camera never opened on Android before 0.9.1** — no `<queries>` for `IMAGE_CAPTURE`, so wry fell
  back to the gallery (`decisions.md`, 2026-10-18). Fixed in the manifest injection; **not yet seen on
  a phone**.
- **Trap: the generated manifest is rebuilt every build.** Anything Android must be told goes in
  `ci/android-inject-service.sh`, idempotently — an edit to `gen/android` is lost.

## The manual inside the app — limits (2026-10-18)

- **Seen in a desktop browser, not on a device.** A real Chromium rendered the book in a sandboxed
  frame under `MANUAL_CSP`, scripts and all, at 1200px and 360px. The phone's `fmmanual:` scheme
  compiles and is unit-reachable only in thought: whether Android's WebView and iOS's WKWebView
  load a custom-scheme document in a sandboxed frame under the app's `frame-src` is unverified.
- **Trap: a manual link names a heading by id.** Renaming a heading in `docs/src/user/` breaks the
  link; `ci/checks.sh` fails and names it. Keep the id, or change the link with the heading.
- **The book's "use default theme" control writes storage unguarded** (`book.js`
  `delete_saved_theme`) and throws inside the sandbox; the other theme choices still work.
- **Back up and undo menus carry no link** — Back up is actions only (`decisions.md`, 2026-10-15),
  and its explanation is linked from Settings → Vaults & backup instead.

## A backup and everything else at once — what is left (2026-10-18)

- **Proposal pushes still hold the vault lock across the network** (`push_branch` inside the
  proposal arms, `commands.rs`). Opening something while a proposal is being sent still waits.
- **Saves still wait for a commit or a merge**, which hold the vault lock as before — short, local.
- **Nothing here was measured on a phone.** A WebView trace of a backup plus opening a note is the
  check (`gui-smoothness-plan-2026-10-18.md`, *Measuring*).
- **Trap: a whole-notebook reply is shared** (`parseReply`): writing into one changes what every
  later identical reply returns. Copy before changing.

## Study assistant — current gaps (2026-07-22; agent shipped on-device, see overview.md)

- **`/research` on the phone covers 3 sources, not the general web (yet).** Mobile web search was
  wired 2026-07-24 (`DirectSearch`, now Myrme's `crates/fm-agent-run/src/websearch.rs`): the phone can't run the
  desktop's `search-proxy.py`, so it does the HTTPS in-process (`ureq`/rustls) over three stable
  keyless APIs — **Wikipedia · arXiv · GitHub** — text-only, fail-soft per source. `agent.rs` sets
  `web_direct: true`. **Deliberately omitted: DuckDuckGo (general web)** — it needs brittle HTML
  scraping and blocks scrapers; adding it is the remaining step. (**The desktop searches in-process too**
  since 2026-09-02, when the launch path dropped its shell — so DuckDuckGo is a loss on *both*
  now, not a desktop advantage. Myrme's `pixi run search-proxy` + `--searxng-port 8888` remains as an
  explicit override that restores it.)
- **No stop button.** A thinking turn can't be cancelled from the UI (discussions or note threads) —
  deferred; needs a cancel signal threaded to the in-flight model call.
- **RAG is one hop only** (host note + its `note:`-linked notes, text only). Deliberate: vault-wide
  retrieval fed a tiny model unrelated fragments it parroted. Broader RAG is deferred pending its own
  research (owner: bad RAG is worse than none).
- **Multi-round proposal refinement — context notes** (surfaced 2026-07-22 while testing the
  propose→refine→accept cycle; mechanics proven in `fm-app/tests/proposal_cycle.rs`):
  1. **The agent can't see its own previous draft** (still open, deliberately — kept out for
     simplicity). Context is the *current* host note (still the pre-proposal text until accept) + linked
     notes + discussion; the previous proposal's body lives on a branch, not in any of those. So each
     round **re-generates from prose feedback** rather than *editing* the last draft — a weak model can
     drop things it got right before. Fix when we act on it: feed the open proposal's body back in as
     "your current draft." Larger change (new vault query for the host's open proposal), so not bundled
     with the history fix.
  - **Cross-device angle (owner, 2026-07-22):** the cycle is fully agent-/device-agnostic *mechanically*
    (a round can be qwen3-vl-4b on the laptop, the next Qwen3.5-0.8B on the phone — proven by the cross-device
    assertions in `a_user_iterates_with_the_agent_over_several_rounds_before_accepting`). But the phone
    model has a **smaller context window and weaker instruction-following**, so a thread that refines
    cleanly on the laptop can still regress mid-cycle on the phone, and alternating models can mix
    formatting styles. `ctx` is per-model in Myrme's catalogue (`crates/fm-agent-run/models.toml`); the both-ends pin above
    matters most on the phone's tighter budget.
- **Deleting a first-class discussion root orphans its replies** (they keep a `thread_of` to a gone
  note). Pre-existing; per-message Delete now exists but there's no "delete the whole thread".
- **`pixi run build` rebuilds `agent-serve`** as of 2026-09-02 — it ships in the archive, so it has
  to. Before that it built only fm-serve + UI, and a changed agent kept running the old binary.
- **Math normalisation is a blunt delimiter replace** (`\[`→`$$` etc.) on the agent's reply — fine for
  model output, but would mis-convert a literal escaped `\[` if a model ever emitted prose brackets.
- **Mobile foreground-service / jniLibs / manifest edits live in generated `gen/android/`** (gitignored);
  they are re-applied by committed scripts (`ci/android-{stage-runtime,inject-service}.sh`) on each
  build, not stored in git — a fresh `tauri android init` needs those scripts re-run.
- **The launcher's stale-check includes `ui/dist`**, but fm-serve serves the *embedded* UI, so a
  `ui/dist`-only change (without rebuilding fm-serve) triggers a restart that changes nothing. Harmless;
  the fm-serve binary mtime is the real UI signal.

_Last verified: 2026-07-22 — the **study assistant shipped on-device on both platforms** (see the
"Study assistant — current gaps" section above and `overview.md`); the **"the agent goes out when
formicaria does" teardown is now unit-tested** on both seams (watch-loop `!alive()→stop_model`, and the
shared `PR_SET_PDEATHSIG` backstop moved into `SupervisedModel::launch` — see
`sessions/2026-07-22-lifecycle-ci-tests.md`). Prior: 2026-07-20 (evening) —
**four defects found by an adversarial review of this repo's own code were fixed**, and a second adversarial pass over those fixes found four of them
incomplete; see `sessions/2026-07-20-four-bugs-a-review-found.md`. The durable lessons are in
`decisions.md`. Also fixed: **`verify` was checking a hardcoded `notes/`**, so a Track-V vault whose
`vault.json` puts notes in `docs/` got "verified 0 note(s): 0 error(s)" and exit 0 — an
integrity checker passing a vault it never opened. `inspect_path` had the same hardcode and
would preview such a folder as empty. Both now ask `Descriptor::notes_dir`, as `backup` always
did. Standing traps that came out of it: a `copy_note`-style "strip user text" fix
must enumerate the **typed** `Object` fields (`status`, `tags`) and not only `extra`, because a
map-shaped fix silently misses them; and a git merge driver must **never exit non-zero**, since
git reads that as a conflict while leaving the file clean.

Prior: 2026-07-20 — **media on Android works end to end**: attach a file, it lands in the
vault, the note renders it (`sessions/2026-07-20-capture-on-a-real-phone.md`). The bug that hid
this for days was that **Android delivers no request body to a custom-scheme handler**, so every
photo was stored as zero bytes while ingest reported success; the giveaway was that every capture
produced the same reference — the SHA-256 of the empty string. Ingest now goes through the
`fm_ingest` IPC command as base64, which is the only binary transport the platform leaves open.
Prior: 2026-07-19, the Android byte path for media
(`sessions/2026-07-19-media-on-the-phone.md`) — blobs stream over a `fmblob://` protocol handler,
because a phone has no HTTP server and media worked in neither direction before. Prior: after git-over-HTTPS started working on Android
(`sessions/2026-07-19-git-on-the-phone.md`): the trust store is loaded into libgit2 from memory,
because `openssl-src` builds every Android target with `no-stdio` and no file-based certificate
loading can work there at all. Prior: multi-method vault acquisition and the stale-merge-driver fix
(`sessions/2026-07-19-acquiring-a-vault.md`). Prior: 2026-07-18, after the dispatch extraction,
the blob route, the sync loop and the
scene merge (`sessions/2026-07-18-dispatch-and-blob-route.md`,
`sessions/2026-07-18-sync-loop-and-scene-merge.md`). Prior: the mobile-port code audit
(`sessions/2026-07-18-mobile-port-plan.md`); 2026-07-16 (assets/status/kanban/slash-menu/
edit-gesture)._

> **Looking for what to work on?** This file is the honest *description* of rough edges,
> including ones we have decided to live with. The ranked **work queue** — with what "done"
> looks like for each — is [outstanding.md](./outstanding.md).

## Android startup/shutdown — what two adversarial audits found and this pass did NOT fix (2026-07-31)

The gray-screen fix and its tests are in
`sessions/2026-07-31-the-gray-screen-on-first-open.md` and `decisions.md#track-m`. These are the
*other* findings from auditing the launch and teardown paths — all anchored, none fixed:

- **A kill mid-`pull` leaves a vault mid-merge — now recoverable from the app, which it was not.**
  Fixed 2026-07-31 (`decisions.md#git`): both backends' `commit_all` refuse while anything is unmerged
  and, once the index is settled, commit the merge with **both parents** and call `cleanup_state()`.
  Previously `cleanup_state` had exactly one call site and `commit_all` never inspected `repo.state()`,
  so a resolution committed with the second parent silently dropped and `push_squashed` /
  `merge_proposal_branch` refused **forever** — reached by a `SIGKILL` with no user action at all, and
  on Android a `SIGKILL` is how the app is normally closed.
  **What remains:** the window *inside* `pull` (between `repo.merge()` and its commit) still leaves
  `MERGE_HEAD` on a hard kill — deliberately, exactly as an interrupted `git merge` does. The
  difference is that the conflict surface now finds it, explains it, and can settle it.
- **The assistant installs itself, and the desktop gaps this section described are closed**
  (2026-09-02, `decisions.md#agent`). `fm-serve` depends on `fm-agent-run/download`, `pixi run
  build` builds that crate, and the archive carries `agent-serve` + `models.toml`; support is
  decided by a live memory reading rather than an OS list. Audio transcription self-installs on
  Linux and Windows. What follows is the record of the state before that, kept because the *chain*
  is the value — not because any of it still holds.
- **What was missing on the desktop was `fm-agent-run/download`, not `fm-serve/agent`** (corrected
  2026-09-02). The `agent` feature was always on in the shipped binary; the `download` feature was
  not, `pixi run build` did not build `fm-agent-run`, and `release.yml` staged nothing AI-related —
  so a downloaded copy reported "the assistant is not on this machine yet" **even on Linux**. All
  four are now false.
- **macOS still has no upstream speech-to-text build.** whisper.cpp v1.9.1 publishes Linux and
  Windows binaries and none for macOS, so transcription is unavailable there — a missing *artifact*,
  not a missing implementation, and the app says so in those words. Adding it is a URL and a hash on
  the day upstream publishes one.
- **Superseded 2026-09-02, kept for the chain:** *The assistant runs on Linux and Android only* — `fm_agent`'s resource monitor reads `/proc` and
  **fails closed** everywhere else, so on Windows and macOS `preflight::admit` refuses before a model
  is spawned. Since 2026-08-29 the settings row says so instead of offering the switch, so this is a
  stated boundary rather than a silent one; it stops being a gap when those platforms get a monitor
  (`GlobalMemoryStatusEx` / `host_statistics64`), not by relaxing the gate. **Residual:** the
  capability check covers the OS, the stack and the tools it shells out to, but **not the weights** —
  a machine with `agents/` and no GGUF still turns the assistant on and fails at the model server.
- **Android reclaiming the WebView renderer kills the app, silently**, because `RustWebViewClient`
  has no `onRenderProcessGone` override and the framework default is to kill the process. So a
  memory-tight phone can make formicaria vanish with nothing saying why. **A logging override cannot
  be injected from `ci/android-inject-service.sh`** — tried 2026-07-31: anything under `gen/android/
  .../generated/` is rewritten by tauri's own codegen *during* `tauri android build`, i.e. after the
  pre-build hook has run, so the patch reappeared and vanished on every build with no error anywhere
  (`AgentService.kt`/`MainActivity.kt` are patchable only because they live outside `generated/`).
  Needs a Gradle source-transform or an upstream hook; not worth it for a log line, but **do not
  spend the afternoon rediscovering why the awk block "didn't work"**.
- **Turning the assistant off leaves its foreground notification up.** `agent::set_running(false)`
  kills the model but nothing calls `stopSelf`/`stopForeground`, so "formicaria study assistant —
  Running on your device" persists over an app that is running nothing. (The worse half of this — a
  `START_STICKY` service resurrecting a *hollow* process with no Rust in it at all — was fixed.)
- **The `unsafe set_var` calls' stated justification is false.** `mobile/src-tauri/src/lib.rs`'s
  `configure_paths` and `fm-app/src/secrets.rs` both say "single-threaded, before any vault is
  opened"; the webview is already loaded and invoking by then, and bionic's `setenv` is not
  thread-safe. The window is small and the fix is not obvious — but do not trust the comment.
- ~~**A `configure_paths` early return produces a *wrong* screen, not a blank one.**~~
  **Fixed 2026-09-04** (`decisions.md`, *a shell that cannot configure its paths refuses*): the
  failure is logged as a sentence and recorded in a `OnceLock` that `boot` consults first, so the
  app says what happened instead of presenting a first-run form that cannot save. `configure_paths`
  also logs `vault root:`, and `ci/android-smoke.sh` asserts that line exists **and precedes**
  `vaults ready` — proven red on the emulator by removing it.
- **A very large import may not land as one commit.** `vcs::commit_all` hands every path to `git`
  in a single argv, three times (`ls-files`, `add -A`, `commit --only`). Every other caller commits
  a handful; an import commits thousands, and somewhere past roughly fifty thousand paths that
  exceeds `ARG_MAX` and the commit fails. **The notes are on disk and in the index either way** —
  only the "undo it in one step" property is lost — and the import report says so in those words
  rather than claiming success. Fixing it means batching the staging while keeping one commit,
  which changes a function every write path shares; not worth doing until someone actually has a
  graph that size.
- **An import runs `vipsthumbnail` once per attachment, under the vault lock.** The genuinely heavy
  parts (hashing, `pdftotext`) already happen with the guard released, but `commands::asset_note`
  thumbnails inside the write loop and is reused deliberately rather than reimplemented. A few
  hundred images is seconds; a few thousand is not. See `papers-plan.md` B5 for the shape.

- **A paired device's microphone needs the certificate installed, and there is deliberately no
  way around that.** `getUserMedia` requires a secure context, so it works over the TLS listener
  and not over the plain-HTTP fallback (`--no-default-features`, or a machine where no
  certificate could be minted). **No click-through path is offered** — see `decisions.md`'s TLS
  exception for why. **Photo/video capture never needed any of this**: it is a plain
  `<input type="file" capture="environment">`, a picker rather than `getUserMedia`. `/transcribe`
  also treats an *attached* clip identically to a recorded one, so the fallback is real.
- **Nothing verifies the certificate for the user.** There is no CA, no OCSP, no CRL — trust is
  the human comparing the SHA-256 fingerprint Settings prints against what the device shows,
  once. Consequently **"Disconnect all devices" revokes tokens, not trust**: a device that
  installed the certificate still trusts this computer until the profile is deleted there.
- **The share cookie is not port-scoped, because no cookie is** (RFC 6265). A token set on the
  share port is sent to every port on that host. `Secure` keeps it off plain-http listeners
  entirely, which is most of the exposure; what remains is another *https* service on the same
  machine. `__Host-` would not fix ports either — nothing does.
- **A blob hash is still an existence oracle across the boundary.** The Origin check is POST-only,
  so a page that already knows a sha256 can put it in an `<img src>` and learn from
  `onload`/`onerror` whether this machine holds it. It cannot read the bytes (no CORS headers, and
  do not add any). Known and accepted: the hash has to be known first, and the alternative is
  authenticating subresource loads, which cookies are the only mechanism for.
- **A refused cross-vault write answers `500`, not `403`.** `api()` maps every `dispatch` error to
  500, so "no vault named 'personal'" arrives with the wrong status. The *message* is right and
  is deliberately identical to a nonexistent vault (a caller must not be able to probe for names),
  but the status code is sloppy. Fixing it means classifying `dispatch`'s error type, which is a
  larger change than this feature.
- **Sharing applies at the next launch**, deliberately (the `agent.rs` precedent) — starting and
  stopping a listener under live connections buys nothing a reopen does not. The Settings toggle
  says so; if it ever stops saying so, that is the bug.
- **Android can carry bytes to the app only as base64 in a JSON string**, and that is a platform
  limit with no workaround at this layer. Both binary doors are shut: Tauri states *"On Android,
  `InvokeBody::Raw` is not supported"*, and wry intercepts through
  `WebViewClient.shouldInterceptRequest(view, request: WebResourceRequest)` — Android's
  `WebResourceRequest` has **no body accessor**, so a POST to a custom scheme arrives with its
  body silently dropped. That silence stored every phone photo as zero bytes for days. Ingest
  therefore goes through `fm_ingest` with the file base64-encoded, capped at `MAX_INGEST`
  (**16 MB since 2026-08-20**, down from 48 — see `decisions.md#track-m`: the old number counted
  the string and not the ~10 copies the transport makes, so it permitted a ~600 MB transient and
  an unexplained renderer kill).
  **Chunked ingest lifted the ceiling on 2026-09-04** (`decisions.md`, *a file is sliced, so its
  size stops being a memory limit*), so a file over 16 MB is no longer refused — it is sent in 2 MB
  slices through `fm_ingest_chunk` + `fm_ingest_finish` over `BlobStore::put_file`, and **video on
  Android works**. 16 MB is now the threshold between the cheap single-shot path and the chunked
  one, not a refusal. The orphan-session hazard the plan named is handled by an age-based sweep at
  boot (`fm_core::chunked::sweep`).
  **Both ends of the bridge are now tested** (they were not, which is how the zero-byte photo
  shipped): `fm-app/src/wire.rs` for the decoder, `ui/src/lib/ingest.phone.test.ts` for the
  encoder and the ceiling, `fm-app/tests/mobile_workload.rs` for a real multi-MB photo.

- ~~**The phone's `fmblob` handler holds a whole blob in memory, honours no `Range`, and ships none
  of the desktop's security headers.**~~ **Fixed 2026-09-04** (`decisions.md`, *the phone's blob
  route answers a `Range`, and stops lying about it*) — `parse_range`/`inline_safe`/`blob_reply` are
  in `fm_app::wire` and tested in the gate, the handler seeks and reads one window, and it sets
  `nosniff`, a CSP and the disposition allowlist. **One thing it does NOT close**, and it matters:
  an actual ranged fetch has never run on a device. Verified by compilation and by the shared tests;
  a negative control on the emulator proved the handler is not reached from any screen
  `android-smoke` drives. That belongs to `outstanding.md` §1.1. Original entry, for the chain:
  *(Moved here 2026-09-04 from `papers-plan.md` B4, which is where it had been recorded and is not
  where anyone looks.)* `blob_response` (`mobile/src-tauri/src/lib.rs`) calls
  `dispatch("resolve_asset", …)` and returns `out.into_bytes()`: no `Accept-Ranges`, no `Range`
  parsing, a hardcoded `application/octet-stream`, and `Access-Control-Allow-Origin: *`. Its comment
  says *"a GET streams, and `<video>` can seek without the file ever being held whole in memory"* —
  **none of which is true**, and the *"streams"* half is not even achievable: Tauri's
  `register_uri_scheme_protocol` returns `Response<Vec<u8>>` and has no streaming body type. What is
  achievable is `Range`, which bounds the peak to one slice.
  **Worse since 2026-09-04**: chunked ingest removed the upload ceiling, so the files this path must
  serve are now unbounded — a 200 MB video is a 200 MB `Vec` plus wry's copy, on the device with the
  least memory.
  **And separately**: `fm-serve/src/blob.rs` sets `X-Content-Type-Options: nosniff`, a CSP, and an
  `inline_safe` allowlist forcing `Content-Disposition: attachment` for anything not known-safe. Its
  header argues that a blob reachable as a same-origin URL is a navigation hazard **because blobs
  arrive from collaborators through the merge driver** — an argument that is platform-independent,
  and the phone has none of the mitigations.

- ~~**Ingest holds the global vault lock across two subprocess spawns per file.**~~
  **Fixed 2026-09-04** (`decisions.md`, *the vault lock is not held across a subprocess or a
  revwalk*), together with `activity`'s revwalk. Both are pinned by a rendezvous test in
  `fm-app/tests/dispatch_concurrency.rs` — 5 s blocked versus 0.06 s free, measured both ways.
  Original entry, for the chain:
  *(Moved here 2026-09-04 from `papers-plan.md` B5.)* The `ingest` **and** `ingest_finish` arms in
  `dispatch.rs` take the guard and keep it through `fm_core::ingest`'s `pdftotext` and
  `vipsthumbnail` spawns, so a bulk import freezes every tab — the estimate on the record is 25–40
  minutes for 5,000 PDFs. Several arms in the same file already drop the guard before slow I/O
  (`run_backup`, `run_import`, `open_skipped`) and `run_import`'s comment states the rule the fix
  must follow: **re-resolve the vault after re-taking the guard**, because it may have been
  forgotten or moved while the work ran.
  **`ingest_finish` is new (2026-09-04, chunked ingest) and inherited this** — which is the worse
  half, since it is the path built specifically for large, slow files.

- **The read view asks for a thumbnail now; *generating* one on Android is still missing.**
  *(Half fixed 2026-09-04 — `decisions.md`, *the read view draws the small copy*.* `render.ts` uses
  `asset.thumb ?? asset.url` for images, and `resolve_asset_bytes` falls back to the full blob so a
  phone-ingested image without a derivative still renders. What remains is M8: nothing on Android
  can *make* a thumbnail, so on a phone the fallback is the normal path and the full-resolution
  decode is unchanged there.)* Original entry: Easy to mis-diagnose as an
  Android gap, and it is not. `ingest::thumbnail` shells `vipsthumbnail` and writes
  `derived/<hash>/thumb.webp`, but the only readers are `fm-cli` and `asset_status`'s `has_thumb`
  flag; `NotePanel`'s resolver calls `assetUrl(ref)` without a `kind`, so every inline image is the
  **full blob** on desktop and phone alike. *(Corrected 2026-09-04: `assetUrl` does take a `kind` —
  `ipc.ts:564` — and `Timeline.svelte:155` passes `'thumb'`, so the feed is fine. It is the read
  view that never asks.)* The Gallery view that used to consume thumbnails was removed. So a note with five 12 MP photos decodes ~200 MB of bitmap
  everywhere — the desktop simply has the memory to survive it.
  **Do not "fix" this by passing `kind: "thumb"` from the phone.** `commands.rs`'s
  `resolve_asset_bytes` hard-errors on a missing thumb (there is no fallback to the full blob), and
  `vipsthumbnail` does not exist on Android — so every image in every note would become a 404
  placeholder. **The fallback has to land first**, and the correct implementation already exists
  next door: `commands::blob_path_of_kind` documents both the fallback *and* why the blob must be
  resolved before the thumb (a `derived/` file must not answer for a vault whose blob the caller was
  never entitled to). The remaining half — *generating* a derivative on Android — is M8 (pure-Rust
  media extraction), deliberately unsequenced in `mobile-design.md`. Mitigated 2026-08-20 with `loading="lazy"` +
  `decoding="async"` in `render.ts`, so off-screen images cost nothing; the on-screen ones still
  decode at full camera resolution.

- **Anything that only happens on the vault heartbeat is untestable in jsdom.** The repeating
  `ping` interval is behind `if (!import.meta.env.PROD) return` (`App.svelte`, deliberately — a
  repeating interval under Vitest is its own bug), so exactly one beat runs at mount and `vaultTick`
  never bumps. Found 2026-08-31 while trying to pin the theme-escape re-arm bug: the test passed
  identically with and without the fix. **Check that a new test fails without its fix**; for this
  class it cannot, and the honest answer is to say so rather than ship a green tick that means
  nothing.

- **A `.view` file can no longer be removed from inside the app, on any device.** Save, Rename and
  Delete view were withdrawn on 2026-08-31 (*"views are basically fixed for now and view
  customization will need its own design plan"*). The commands and their tests survive; only the
  buttons went. So a stale view — one a collaborator pushed, or one made before the withdrawal —
  is removed by deleting `<vault>/views/<name>.view` and letting git carry it. **Accepted
  knowingly**, when the first instance came up the same day; the design plan is where it gets a
  real answer.

- **Each device has its own vault clone, so deleting a file on the laptop changes nothing on the
  phone until it is pushed *and* pulled.** Obvious once stated, and stated because it was not:
  "Active" was deleted from the laptop's vault, reported as done, and was still on the phone —
  the two are separate clones synced by git, exactly as designed. The tell is
  `git -C vault rev-list --count origin/main..HEAD`. On 2026-08-31 that was **144 commits, three
  days**, because Back up had not been pressed since 2026-08-28 — so the phone was missing far
  more than the one file anybody was looking at. **Check that number before concluding a vault
  change did not work.**

- **A UI change is not on the owner's screen until `pixi run build` — `ui/dist` freshness proves
  nothing.** `fm-serve` serves the copy of the UI **baked into the binary** unless `FM_UI_DIST` is
  set (`crates/fm-serve/src/main.rs:1109-1111`), and the desktop icon — which is how the owner
  actually launches it — sets only `FM_OPEN`/`FM_AUTO_SHUTDOWN` (`packaging/formicaria.sh`).
  `FM_UI_DIST` is the **dev** path (`pixi run serve`), and only there does a rebuilt `ui/dist` plus
  a reload show new work. On 2026-08-31 this cost a full review round: two rounds of UI work were
  finished, `ui/dist` was verified fresh, the owner was told to reload, and they reported three
  already-fixed faults because the binary was four hours old. **Check `target/release/fm-serve`'s
  mtime against `ui/src`, never `ui/dist`'s.** The failure is silent in both directions — nothing
  warns, and the result looks like a broken change rather than an old one.

- **The phone's only reliable diagnostic channel is the one the shell forwards** (half-closed
  2026-09-03; the finding below is not history — it is why the forwarding exists): `eprintln!`/stdout never reaches logcat from a
  Tauri Android shell, and — found the hard way on 2026-07-20 — the WebView routed **no `console.*`
  output there either**: a signed, installed, MD5-verified build full of `console.warn` produced
  zero lines while the native `ca-bundle:` log from the same run came through fine. **That cost a
  full build/sign/install/ask-the-owner round trip.** The shell now injects a script forwarding
  `console.error`, `console.warn`, `window.onerror` and `unhandledrejection` to `fm_log`, which
  writes them through the same `log` sink tagged `web:` (`decisions.md`, *the WebView gets a
  voice*). **`console.log` is still not forwarded, by design** — only failures — so anything you
  want to read off a device that is not an error must still be rendered on screen. **Unverified on
  hardware**: it cross-compiles for `aarch64-linux-android` and nothing here has run it on a phone
  or a Simulator.

- **A phone vault holds the only copy of its media.** App-private storage is wiped on uninstall,
  `blobs/` is gitignored so a push does not carry it, and restic — the one thing that does — is a
  binary Android does not have. Losing notes is bad; losing the only copy of a photo is worse, and
  capture makes that materially more likely. No answer yet.

- **A phone surface must not invent its own inset number.** The shell reads `WindowInsetsCompat`
  and writes the real values into `--safe-*` (2026-08-31), and `app.css` keeps a floor beneath them
  for the moment before that fires. Both of those are *shared*. What still bites is a surface that
  reads raw `env(safe-area-inset-*)` or hard-codes a pixel offset: it gets neither the real value
  nor the fallback. Three did — `.board-exit`, `.theme-escape`, and `UnrecordedPanel`'s local
  `3.25rem` guess — and each was found on a user's device, by a screenshot, never by a test.
  **Read the tokens.**

  **And the bridge published a zero that defeated the fallback** (fixed 2026-09-08). This is the
  sharper trap, and it is not the one it first looked like. `addDocumentStartJavaScript` runs the
  apply script at *document start*, when the inset listener has not fired and `top` is `0f` — so the
  page opened with `--safe-top: 0px` set as an **inline property on `:root`**, which outranks the
  `@media (pointer: coarse)` floor completely. The floor was not too small on Android; it was
  **never in force there**. A user's phone has a cutout of `DisplayCutout insets=Rect(0, 130 - 0,
  0)` / density 3.25 = 40 CSS px, and the top control rendered at `y = 0`; reported as *"we cannot
  use top pixels."*
  **The lesson, which is general:** a layered design — real value, else fallback — only holds if the
  upper layer stays *silent* until it knows. Publishing `0` is not falling back, it is overriding
  with the worst answer through the very mechanism (an inline property) chosen to win. Either say
  nothing until you know, or say something true: `MainActivity.fallbackTop()` now answers with the
  device's own `status_bar_height` unioned with `safeInsetTop`, so there is no zero state. The CSS
  floor was raised to 2.75rem and pinned by `ci/checks.sh` as well, but that guards only a touch
  device with *no* bridge — it is not what fixed this.
  Settings → *This machine* now prints the resolved values, because on this phone
  (logcat suppressed, above) there was no other way to tell a broken bridge from a short floor.

- **A surface that covers the screen must not size itself in `vh`, and must say what scrolls.**
  The sibling of the rule above, and it bit harder. Every dialog is `position: fixed` inside
  `.app`, which is `height: 100dvh; overflow: hidden` — **the document never scrolls**, so an
  overlay that outgrows the screen has no fallback at all. `BackupPanel` shipped with no
  `max-height` and no `overflow` and lost its own primary button; three siblings capped in `vh`,
  which is *the tallest the viewport ever gets*, so a retracting URL bar or the keyboard made them
  taller than the screen; and `HelpPanel` had **no overlay CSS whatever**, because its markup
  copied `class="sheet"` from `App.svelte` and Svelte scopes that rule to App's own elements.
  Fixed 2026-09-01 (`decisions.md#ui`) and now CI-guarded — but the guard checks units and
  scrollports, not duplication, so a sixth hand-written copy of the block would still pass.
  The nav-bar floor is `--bar-floor`; do not retype `3.25rem`.

- **The Android git token is app-private storage, not the Keystore.** The owner chose
  hardware-backed; what shipped is a 0600 file in the app's private directory. The kernel
  isolates it per-UID so no other app can read it — genuinely stronger than the plaintext
  `~/.git-credentials` that `credential.helper store` leaves on a Linux desktop — but it does
  not survive root, does not stop someone holding the unlocked phone, and is not hardware-backed.
  Closing it needs a Tauri Android plugin with a Kotlin/JNI layer this repo does not have.
  Mitigated meanwhile by the UI telling the user to scope a fine-grained token to one repo with
  an expiry, which is what actually bounds a leak (a PAT is a bearer token, **not** device-bound).

- **A gesture control must not remember what you did last.** The pane-header wheel rotator shipped
  two direction-dependent bugs within an hour on 2026-07-20, and both were the same mistake: what
  a step *cost* depended on history rather than on the gesture in front of it. First a blocked
  accumulator was *held* at the threshold, pre-charging the direction you were already going;
  then a cooldown that a **reversal cleared and continuing did not**, so after any step one way
  was throttled and the other fired instantly. Each passed a single-example test while being
  visibly lopsided in use. It now has no direction memory at all — a detent turns one view
  immediately either way, and only smooth scrolling accumulates. Pinned by a test that drives an
  arbitrary lopsided sequence of notches and requires the view to land exactly where the
  arithmetic says, which no direction-dependent rule can satisfy.

- **A round button needs both axes set, and the coarse-pointer rule only sets one.**
  `@media (pointer: coarse)` gives toolbar controls `min-height: 2.75rem` and horizontal padding
  — right for a pill-shaped chip, wrong for a circle, whose width comes from its own rule. The
  red plus shipped to the emulator as a visible ellipse on 2026-07-20. `svelte-check` cannot see
  this; one screenshot can.

- **A reload does not recover the app, and a first-time user found that out. Cause not
  established.** From the only outside report there is
  ([#2](https://github.com/formicaria-org/formicaria/issues/2), macOS, v0.2.1, 2026-08-30):
  *"I was taking my first note and clicked something, then this happened. Reloading the page
  didn't help. I had to rerun the start file. In general, I can't reload the page, I need to
  restart it to reload it."* The screenshot shows the chrome intact and the Activity pane holding
  real data, while the note pane's whole body reads **`TypeError: Load failed`** — Safari's wording
  for a failed `fetch()`, i.e. a network-layer failure rather than an HTTP error status.

  **Ruled out so far** (each checked against the v0.2.1 tree, which is what they ran):
  - *The reload tripped auto-shutdown.* v0.2.1's watchdog was `IDLE = 90s` / `STARTUP = 60s` with
    no `pagehide`/goodbye path at all — those came later. A one-second reload cannot cross a
    ninety-second window.
  - *A poisoned mutex wedged the server.* `fm-serve`'s only `.lock().unwrap()` calls are inside
    `#[cfg(test)]`; the request path uses `if let Ok(...)`, and `fm-app`'s vault lock recovers
    explicitly via `into_inner()`.

  **This entry first claimed the cause was `localStorage` surviving the reload. That was wrong**
  and is left recorded rather than deleted, because the reasoning error is the reusable part: a
  reload re-fetches everything the server holds, so "a reload did not fix it" does narrow the
  cause to *something durable* — but persisted client state is only one branch of that, and the
  other is durable state in the still-running server. `TypeError: Load failed` points at the
  second, and the guess was made without opening the screenshot that says so.

  **What was actually fixed (2026-09-09), since the cause is still open.** Whatever stopped the
  server, the app had *nothing to say about it*: every background failure is swallowed, so a raw
  `String(e)` in one note pane was the only witness a user got. `invoke` now tells the two failure
  shapes apart — `fetch` rejects with a `TypeError` when nothing answers and resolves non-ok when
  the server refuses — and two consecutive network-level failures raise a banner saying the app has
  stopped, that the notes are safe, and that reloading first cannot work. That does not fix the
  disappearance; it stops a stopped server presenting as a wedged interface, which is the part the
  reporter could not get past.

  **And a search for the persisted-state wedge found none.** All ten `localStorage` keys were
  checked for a value that leaves the app unusable with no control on screen to undo it, and every
  candidate has an in-app exit (`fm-panel`'s toggle stays live, `fm-theme` falls back to a complete
  palette, `fm-board-order` appends anything unnamed, `fm-workspace`'s `active` is clamped, a note
  pane keeps its own ✕). The `fm-hidden-vaults` trap was real **at v0.2.1** and was fixed on
  2026-09-08 by `8845283`; it was never reachable on a first run, because with one vault the filter
  never renders. So there is no known wedge to fix — a reset control would be insurance against the
  class, and should be argued for in those words rather than by pointing at a trap that exists.

- **A large attachment pushed from the phone can die mid-transfer, and the cause is not
  established.** Reported 2026-09-09, on the first backup after the phone learned to send
  attachments at all: `SSL error: error:80000020: system library::Broken pipe` — OpenSSL's
  `ERR_LIB_SYS` / `EPIPE`, i.e. the far end closed the socket while libgit2 was still writing.
  **What is known.** The same phone had pushed successfully minutes earlier, so the token and the
  Android CA path are both fine; every blob that has ever reached the remote is ≤ 0.43 MB, and a
  phone photo is an order of magnitude larger. Two variables moved at once — size, and the device
  doing the pushing — so neither is isolated. `push_squashed` uses default `PushOptions` with only
  credential callbacks: no transfer tuning, and libgit2 has no `http.postBuffer` equivalent.
  **What is not a risk.** The rollback is correct: `push_squashed` captures `head_before`, and every
  failure path soft-resets to it, so a failed push leaves the vault's history exactly as it was.
  Verified by reading the error path — nothing was lost in the reported incident.
  **The transport, established 2026-09-09 and worth not re-deriving.** The phone links libgit2
  **1.9.4** (git2 0.21.0 / libgit2-sys 0.18.5+1.9.4) with vendored OpenSSL 3.6.3. A push is git
  smart-HTTP **protocol v0**: `GET /info/refs?service=git-receive-pack`, then one
  `POST /git-receive-pack` carrying the ref pktline *and* the pack in a single body, with
  **`Transfer-Encoding: chunked`** — a compile-time constant for receive-pack, no `Content-Length`,
  no option. The pack is streamed in ≤1 MiB deflate chunks, not buffered whole. **There is no SSH
  transport in the binary at all** (`libssh2-sys` is in neither lockfile). Chunked is *not* the
  anomaly — real git pushes chunked above `http.postBuffer` too, and `http.postBuffer` itself
  appears nowhere in the vendored libgit2 tree, so it is inert here.

  **A named upstream bug, still open, and this version is affected.** libgit2
  [#6385](https://github.com/libgit2/libgit2/issues/6385), *"Broken pipe error while pushing over
  HTTPS (again)"* — open since 2022-08-17, reported as reproducible only on big repositories. Its
  ancestor [#6205](https://github.com/libgit2/libgit2/pull/6205) states the mechanism plainly:
  *"github.com will terminate a git-receive-pack command over http if it is idle for more than 10
  seconds. This is easily exceeded for a large push."* That fix **is** in our tree, so the
  pre-#6205 form is not ours — but the structural gap remains: **one keep-alive connection carries
  the advertisement and the pack**, sits idle for the whole single-threaded
  `git_packbuilder__prepare` in between (`pb_parallelism` defaults to 1), and is then reused with
  no liveness check. Real git sends a `0000` probe first whenever a request outgrows
  `http_post_buffer` (~1 MiB); libgit2 has the same `send_probe`, but `needs_probe` fires only for
  **NTLM and Negotiate**, and we authenticate with Basic — so it never runs, and there is no option
  to force it.

  **MEASURED 2026-09-09, and size was never the variable.** The instrumented push reported:

      after 83304 ms: 0 of 0 objects, 0 bytes of pack sent; packing Deltafication 150/150

  Pack preparation *finished* — 150 of 150 objects deltified — and then the first write to the
  socket got `EPIPE`. **Nothing had gone on the wire at all.** So the connection was already dead
  when the body began: it had carried the ref advertisement and then idled for 83 seconds while
  packing ran, and GitHub closes an idle `git-receive-pack` after about ten. That is #6385 exactly,
  and it settles hypothesis (a) against (b) and (c) — a mid-upload drop would have shown megabytes
  sent, and a flaky link would not have been deterministic four times over.

  **What costs the 83 seconds is delta-searching photographs**, which cannot succeed: incompressible
  bytes compared against each other to discover that every pair is unrelated. Fixed by capping the
  delta search at 512 KB, so notes still delta against their own history and media does not, plus
  `packbuilder_parallelism(4)` for what remains — see `git_native::keep_packing_quick` for why the
  only reachable lever is `pack.deltaCacheSize` (libgit2 reads that one key into
  `big_file_threshold` as well) and what happens if upstream ever fixes that.

  **The batching built for this was aimed at the wrong quantity** and is kept anyway: it bounds
  packing time as a side effect of bounding bytes, and it makes a failure resumable. But the budget
  is bytes where the constraint is seconds, and that mismatch is now understood rather than
  guessed. The old paragraph below is left for its reasoning about what could not be distinguished
  before the measurement:

  The two anchors were tens of KB (works) and ~16 MB (fails, 4/4) with nothing measured between. Across that
  gap bytes, object count, pack-preparation CPU, upload duration and per-object memory all move
  together. The desktop's small successes constrain nothing: it shells out to the `git` binary and
  is a different implementation entirely.

  **So the push is instrumented rather than guessed at** (`git_native::push`): the two callbacks
  `git2` has always exposed and this repo never used — `push_transfer_progress` and
  `pack_progress` — now append *"after N ms: X of Y objects, Z bytes of pack sent"* to the error.
  Nothing sent and a failure time ≈ prepare time means the socket was already dead (#6385, and the
  lever is the idle window). Megabytes sent before it dies means the connection dropped mid-upload,
  and the lever is batch size or the link. One Wi-Fi run then separates the link from both.

  **Ruled out as first moves, with reasons**: SSH (no transport compiled in, no upstream evidence,
  widens what ships), `http.postBuffer` (provably inert — zero occurrences in the vendored tree,
  and tried at three sizes on #6385 with no effect), and a bundled `git` binary, which contradicts
  Track M ruling 2 verbatim — *"no design may assume an executable subprocess on device"* — and so
  would need a written dated reversal before it could even be proposed.

  Also found, incidentally: libgit2 reads `pack.deltaCacheSize` into **both** `max_delta_cache_size`
  and `big_file_threshold`, so `core.bigFileThreshold` is inert and the only reachable lever also
  resizes the delta cache.

  What was already fixed is the reporting — a hexadecimal error code was the headline; `plainError`
  now says the connection dropped, that nothing was lost, and that it is safe to retry, keeping the
  raw text as the detail that tells the causes apart.

- **A media query adds no specificity, so a width-scoped hide can lose to a utility class.**
  `.panel-toggle { display: none }` inside `@media (max-width: 59.999rem)` and
  `.icon-btn { display: grid }` at the top level are both (0,1,0). They tie, and **source order
  decides** — `.icon-btn` sits ~300 lines lower, so it won: the collapse chevron rendered on every
  phone and did nothing there, because a bar has no panel to collapse. Reported 2026-09-08.
  **This was the second instance**, and the first one's lesson was already written down three rules
  above it (the `.panel-views` rail, invisible at every width from the day it was added) — which is
  why it is now a check rather than a third comment: `ci/checks.sh` fails a bare one-class hide
  inside a `@media` on any element that also carries `.icon-btn`. Qualify the selector
  (`.topbar .panel-toggle`) so specificity decides rather than position. A bare hide on a class
  with no rival (`.save-label`) is fine — the rule is *outrank your rival*, not *always qualify*.
  jsdom applies no CSS, so the tests that find these buttons cannot tell you they are visible.

- **Narrow layouts hide every `.icon-btn` in the top bar** (`[data-layout='single']` *and* the
  `auto` media query), because those controls live in the bottom `ViewBar` where the thumb is.
  Reusing that class for anything that must stay visible on a phone makes it silently vanish
  there — nearly shipped for the collapsed search button on 2026-07-20.

- **A handler that clears its own trigger removes the only sign it ran.** `getTheirChanges`
  empties `movedVaults` as its first statement, so the "get changes" chip vanishes the instant it
  is pressed — and before 2026-09-08 nothing replaced it for the seconds or minutes the pull then
  took. The user cannot tell that from a dead button. Any control that starts slow work must leave
  something behind that says it started.

- **A helper with no callers here is usually an unfinished feature, not dead code.** `syncing()`
  carried the docstring *"what a global 'syncing…' indicator reads"* and had zero consumers for as
  long as it existed; `needsAttention()` still has none. Deleting such a function as unused loses
  the design note attached to it — check what it was *for* before assuming nothing wants it.

- **A width `@media` placed above the rules it overrides loses, silently.** Both settings sheets
  define `.k`, `.line`, `.assets input`, `.vault` and `.row input` *below* their first `@media`
  block, at equal specificity — so a narrow rule written next to the existing `(pointer: coarse)`
  one compiles, warns nothing, and does nothing. Cost one full screenshot round on 2026-09-08.
  Width blocks go last in the sheet.

- **`.caps` is eight lists of two different kinds, and `.k` labels both.** Only *This machine* is
  key/value; the other seven are choice rows where `.k` is the option's name. A rule written for
  one shape hits all eight — the first narrow attempt drew a left border around every radio in
  Settings. `.facts` now marks the key/value one.

- **`min-width: 0` lets a flex item shrink past its own longest word.** Dropping `.choice .k`'s
  5.5rem reserve to widen the description made "Audio transcription on" print *on top of* that
  description at 390px. The fix is not a smaller reserve but taking the competitor off the row —
  the description wraps to its own line, so the label has no one to be squeezed by. `svelte-check`
  and the whole jsdom suite are blind to this; one screenshot at a stated width is not.

- **A vault that has a destination and has *never* sent raises nothing.** `unpushed` returns
  `None` in that state (there is no tracking ref to count against) and `last_sent` is `None` for
  the same reason, so the backup half of the quiet chip cannot fire — however many notes are
  waiting. Deliberate, and the same ruling that keeps a never-saved vault out of it: *"never" is
  not an age*, and a first run must not meet the loudest alert in the app for having done nothing
  wrong. The Backup panel ("Nowhere to send yet") and the welcome screen own that case. The
  reversal condition is a *count* without a moment — if a surface ever wants "200 notes have never
  left this device", it needs `rev-list --count HEAD` and a different sentence, not this chip.

- **An indicator that a successful auto-save also resets cannot report a backup failure.** The
  standing trap behind `decisions.md`, *an alert that measures saving cannot see sending*: "not in
  history" is `git status`, the quiet chip was `git log -1`, and both are *emptied* by the very
  loop that runs every fifteen seconds. Before adding any alert here, ask what routine success does
  to its input — an alert anti-correlated with its own failure mode is worse than none, because it
  reads as coverage.

- **"Save token" is a separate action from "Join".** Typing a token and pressing Join silently
  discards it; the token only reaches the backend via its own button. Reported from real use.

- **Diagnostics cannot be read from some vendors' Android devices.** Rust's stderr is not routed to logcat
  on Android at all, and some vendors' builds suppress app logcat output besides — `android_logger` output is
  visible on the emulator and silent on a user's phone. Anything that must be diagnosable on a
  real device has to surface in the app's own UI (which is why `config` reports `ca_bundle`).

- **Two transport tiers, one warning, two meanings — decide before the next bulk transport.**
  `notes/` travels by git and `blobs/` out-of-band, so `verify` grades a referenced-but-missing
  blob a *Warning* because it is expected to be transient. A transport that moves the directory
  **whole** inverts that: those vaults have atomic note/blob completeness, and the same warning
  would mean "permanently lost". `vault.json` (`descriptor.rs`) has no field recording which
  kind a vault is. Not urgent — restic acquisition does not create this population, because it
  restores the same two tiers separately — but it lands the moment rclone/p2p/zip does.

- **No "Send a copy", and no auth UI.** Acquisition is in (git clone, restic restore); the
  outbound half is only `git push`. Deferred because the honest non-git form today is "write a
  folder or a zip", which the OS already does. Auth is delegated to each tool's own store, which
  holds on desktop — **but on Android none of those stores exist** (no terminal, no credential
  helper, no `rclone config`), so the phone forces a real Keystore decision the moment a second
  transport needs a secret.

- **Two conflict traps, both fixed 2026-07-31 — the lessons, because the shape recurs.**
  A vault sat **mid-merge for 7 days** on one `DU` ("deleted by us") path — a template deleted on
  the laptop and edited on the phone — with **95 new notes never committed**, because `commit_all`
  refuses while a vault is mid-merge. Two independent defects, and the pairing is what made it
  costly:
  1. The app held **two different definitions of "conflict"**. `commit` asked git for unmerged
     paths (all seven codes), while the list the UI showed was derived by **scanning note bodies for
     `<<<<<<<`**. A delete/modify conflict has no markers and never will — one side has no blob, so
     the `.md` driver is not even called — so the app warned about a conflict it could not show, and
     every message said *"open each one, both versions are marked in the text"*, which for that kind
     is advice nobody can follow. Git's own resolutions (`add` = theirs, `rm` = ours) had **no UI at
     all**, and the owner has no terminal. Now `vcs::conflicted` carries the kind, `resolve_conflict`
     keeps a side *and finishes the merge*, and the Collaboration surface offers both.
  2. **`commit_all` could permanently skip a note, not merely lag.** It stages exactly the paths
     `FileStore::put`/`delete` recorded — correct, so that a vault which is also a project repo never
     has its owner's staged work swept into an `auto:` commit — but that record is **per-process
     memory**. Every note written before the last restart was unstageable *forever*, and nothing said
     so. Now `vcs::unrecorded` lists them and a toolbar chip counts them.
  **The durable lessons:** a surface derived from a *symptom* (markers in text) will silently miss
  every case that lacks the symptom, so derive it from the *authority* (git) and keep the symptom as
  the union; and "history can lag" is a very different claim from "history can be skipped" — the
  second one needs a visible count, because nobody audits git by hand.
  3. A third defect, found the same day by the new differential test and worse than both: **editing a
     note resolves nothing as far as git is concerned** (all three index stages remain), so the
     documented resolution settled nothing, and the note left the UI as soon as the markers were
     tidied. Both backends' `commit_all` were also broken on that path in opposite directions — the
     phone silently committing markers as note content, the laptop erroring with *"cannot do a partial
     commit during a merge"*. Fixed; see `decisions.md#git`, "A backend that cannot finish a merge must
     refuse to commit".
  **Still true:** resolving a marker conflict by *editing* remains the only way to keep both sides;
  `keep theirs`/`keep mine` on a `UU` would discard one, which is why the UI offers **Open the note**
  + **Mark resolved** there instead.
  **And the gate to remember:** a compiler that checks signatures says nothing about behaviour, and
  the suite that catches backend divergence (`pixi run test-native-git`) is **opt-in** — run it
  whenever `commit_all` or `git_native.rs` changes. *(Run 2026-09-04, for the first time: **green**,
  54 tests across 9 binaries. It was framed here as a CI gap and it was never one — it is a pixi
  task that runs on this machine in seconds. The gap was the habit.)*
- **A conflicted note is surfaced only by name** (current behaviour, not a bug): the `.md` driver
  puts the markers in the note *body*, so it opens and resolves in the ordinary editor. `commit`
  answers `CommitResult { committed, conflicts }` and all three callers (the 5 s auto-commit in
  `App.svelte`, `sync.svelte.ts`, `BackupPanel.svelte`) **stop and name the notes** rather than
  silently freezing every commit in a mid-merge vault — the trap being that `commit_all` once
  reported "clean tree" and "I refuse, mid-merge" with the same `Ok(false)`.
- **Reindex still stats every file, on every beat.** `Reindex::Incremental` re-*reads* only
  what moved (Phase 1), but the scan itself is still O(n) `stat`s, and the `ping` heartbeat
  runs it on every beat (15 s, and only while the tab is visible). Now gated by a perf-budget test at 10k notes
  (`fm-core/tests/perf.rs`) — which is what caught the deletion sweep being O(n²) against a
  `Vec` (453 ms → 50 ms per quiet beat, 2026-07-18). Before reaching for a watcher (inotify)
  note that a watcher is a dependency and a per-platform behaviour, which is why polling won
  on the way in.
  **The cold-start half of this is done (2026-08-20), on Android only.** `FileStore::open` is still
  a full rebuild and remains the default everywhere; the phone opens through
  `open_incremental`/`ColdStart::TrustIndex` (see `decisions.md#track-m`). The three
  preconditions this entry named are met: a schema gate (`PRAGMA user_version` vs `INDEX_SCHEMA`,
  doubling as a completion marker written *after* the reindex commits — so marker-present implies
  rows-durable, which is what matters when `SIGKILL` leaves no shutdown hook), the
  `objects(path)` index (which already existed) **plus** the `fts_rowid` seek that removed the real
  cause of "Incremental can be slower than Full" — `forget_path` and `index_object` were both
  scanning the whole FTS table, so incremental was O(2·k·n) — and cold-start tests, now
  `fm-core/tests/cold_start.rs`.
  **What is unchanged is the hazard**: mtime-only detection is blind to every mtime-preserving
  writer (`restic restore`, `rsync -a`, `cp -p`, `tar -x`), which is exactly why this is a
  frontend claim and not a default. `cold_start.rs` asserts that divergence as a *failing* case on
  purpose. Do not extend `TrustIndex` to the desktop.
- **A stale editor can no longer overwrite a merge — but only where `updated` moves.**
  Fixed 2026-07-18: `update_body` takes the **version** the caller last saw — the sha256 of
  the body it loaded, carried on `NoteDetail.version` — and returns the new one; a mismatch is
  `StoreError::Conflict`, and `NotePanel` reloads and puts the unsaved draft back *below* the
  merged text with markers rather than discarding it.
  **Why the existing mtime guard could not cover this:** `FileStore::put` refuses a write
  whose file moved since we indexed it — but `pull` merges and then *reindexes* (a merge is
  invisible until it does), which records the post-merge mtime and stands the guard down
  exactly when it was needed. The staleness lives in the client, so the client declares its
  base.
  **The residual gap is closed too** (2026-07-18): the token is the **sha256 of the body**,
  not `updated`, so an edit that never bumps a timestamp — Vim — still moves it. Measured at
  1.6 ms in release for a 2.8 MB whiteboard body, against a 600 ms save debounce, and pinned
  by a perf budget.
- **On Android the app is normally left by being killed — so "commits can lag" is worse there than
  the desktop framing says.** Swipe-away and an LMKD reclaim are a `SIGKILL`: no unwinding, no
  destructors, no flush. (For a swipe-away that is true only since 2026-10-24 — before, the foreground
  service kept the process alive past it, and the next open was a white screen; `decisions.md#track-m`.) *Back* can do the same — `TauriActivity` sets `handleBackNavigation = false`,
  so a Back that reaches the Activity finishes it and tao's event loop then calls
  `std::process::exit` — **but measured on a user's phone 2026-07-31 it did not**: this frontend
  pushes history (`NotePanel` handles `onpopstate`), so the WebView had somewhere to go back to and
  absorbed the key. **Since 2026-10-09 every view and note opened pushes an entry**
  (`nav.svelte.ts`), so Back exits only from the first screen; the save-lag concern applies there,
  and to the swipe and the reclaim, which always happen. The 500 ms save debounce and the 5 s auto-commit
  are browser `setTimeout`s, so *the ordinary way of leaving the app* can skip both. Since 2026-07-31
  `pagehide`/`visibilitychange` flush them — **best-effort only**: a WebView is not guaranteed to
  deliver either event before the Activity is torn down, and nothing in wry/tauri wires Android's
  `onPause` to the page. Files themselves are never at risk (atomic temp+rename); up to 500 ms of
  *typed text* and a pending commit are.
  **Weakened slightly on 2026-08-20, deliberately.** The flush calls `save()` without awaiting it,
  and while the IPC commands were *blocking* that made the write effectively synchronous —
  `postMessage` did not return until the temp+rename+`sync_all` had completed. Now that the
  commands are `#[tauri::command(async)]` (they had to be; see `decisions.md#track-m`), the write
  starts immediately on a worker instead of finishing inline. Sub-millisecond, and a clear net win
  against removing multi-second freezes from every command — but it *is* a change to what this
  entry promised, and it is written down rather than discovered.
- **The phone shell has never run on a phone.** The reflow and the tap→move menu are verified
  at a narrow viewport, by `pointer: coarse`, and by component tests — not on a device. Chrome's
  touch emulation is *actively misleading* here: it synthesises PointerEvents but does not
  reproduce Android's `dragstart` suppression, so emulation can hide the very bug the menu
  exists to work around. One real device is needed once, to confirm card drag is genuinely dead
  there, the menu is reachable, and the targets are hittable.

- **The suite could not see the phone at all, until 2026-08-20 — and that is why four weeks of
  unusable app produced no red test.** Worth keeping as a *shape of gap*, because it will recur
  for the next platform. Four separate things each made the mobile path unreachable from CI, and
  none of them looked like a hole:
  1. `ipc.ts` chose its backend from a module-scope `const isTauri`, so no test could ever take the
     Tauri branch (it is `isPhone()` in `platform.ts` now, read at call time).
  2. jsdom reports a fine pointer, so every `(pointer: coarse)` branch was dead code
     (`test-setup.ts` supplies a settable stub).
  3. `mock.ts`'s `ingest` hashed the **filename** and discarded the bytes, so no byte-path defect
     could be observed — the zero-byte-photo class of bug was structurally invisible.
  4. `mobile/src-tauri` is workspace-excluded, so `b64_decode` — which every photo passes
     through — had never been compiled by a test (the pure half now lives in `fm_app::wire`).
  Plus two smaller ones found on the way: `asyncUtilTimeout` equalled `testTimeout`, so a slow
  query failed as an opaque *"Test timed out"* with no element name; and the mock's fixture dates
  were literals, so `App.flow.test.ts` went red when the calendar rolled past them.
  **The lesson to carry:** none of these produced a *failing* test. They produced an absence, and
  an absence looks exactly like coverage. When a platform's defects are not reproducing, check
  first whether any test executes that platform's branches at all.

- **Double-click-to-edit could splice an insertion *inside* a reference, corrupting the note.**
  Found on a user's phone 2026-08-20, in real data: a note had been rewritten to
  `asset:sha256-a52bb![JPEG_….jpg](asset:sha256-cd63457f…)` — a second image reference spliced five
  characters into the first one's hash. The app logged `asset_status: parse error: not an asset
  reference` on every startup and the image was permanently broken, with nothing on screen saying
  why.
  **Mechanism:** `clickedOffset` (`NotePanel.svelte`) maps a double-clicked word to a source offset
  by *ordinal* — count the word in the rendered text, find that occurrence in the source. `locate.ts`
  always said that answer is a hint, but the caller used it as a caret. Rendered and source text
  disagree by much more than "syntax the reader never sees": an image's alt text is an attribute and
  contributes nothing to `textContent` **unless the blob is missing**, when the placeholder renders
  it as words; a `note:` chip renders a title where the source has an id; an embed renders a whole
  other note's body. So the drift depends on which blobs happen to be present.
  **Fixed** by `locate.ts::outsideDestination` — the caret is pushed out of any `](…)` destination
  before it is used. That is a floor, not a mapping: the caret can still be a few words off, which
  is an annoyance, where landing inside a reference was silent data loss. **An exact mapping needs
  source positions threaded through `marked` and `extractMath`** and is still not built.
  **The existing corrupted note is not repaired by this** — the fix prevents recurrence only.

- **Trap: `DELETE … WHERE rowid IN (subquery)` is a full scan on an fts5 table.** SQLite pushes a
  `rowid = ?` constraint down to a virtual table's `xBestIndex`, which fts5 answers as a lookup; it
  does **not** push down `rowid IN (...)`, so that form walks the entire full-text table however
  small the subquery is. Same for `WHERE id IN (...)` — `fts.id` is `UNINDEXED`, so the predicate
  is evaluated per row, *including when the subquery is empty*. Both forms were written during the
  2026-08-20 seek work and both silently reintroduced the scan they were meant to remove. Resolve
  the rowid in Rust and delete by equality; guard any legacy `id`-matched delete behind a cheap
  `objects_path` existence check. Costs measured at 8k notes: 1.6× residual growth from the `IN`
  form, flat once it was an equality seek.

- **Trap: a perf budget can measure the wrong denominator and fail on correct code.** The first
  version of `an_incremental_poll_stays_linear_in_what_changed` divided the *whole* incremental
  pass by the number of changed notes, and read 3.7× on a correct implementation — because an
  incremental poll has an inherent O(n) component (`SELECT path, mtime_ns` over every row, a
  `read_dir`, a `stat` per file) that `perf.rs` already budgets separately as the quiet case.
  Subtract the quiet pass at the same `n` and divide what is left. Related: keep the changed-note
  count well above the noise in that subtraction — at 40 the ratio swung 1.07→1.59 run to run and
  looked like a signal; at 200 it is stable.

- **`ping` under heavy contention is not fast.** Measured ~0.5 s worst case while another thread
  hammered `asset_status`/`recent` on a 300-note vault (`fm-app/tests/mobile_workload.rs`). That
  is an artificial worst case and it is inside the 1 s budget the test asserts, so it is not a
  defect — but it is the number to beat if "the app feels sticky while syncing" is ever reported,
  and it is why the budget is a ceiling rather than a target.
- **No per-view object cache.** Board/Agenda/Timeline each YAML-parse the whole
  corpus via `load_all` per request. Same scale caveat as above.
- **Missing media is a warning, never a crash** — by design. A missing blob
  renders the `.asset-missing-inline` placeholder; don't "fix" it into an error.
- **The mock now mirrors one guard deliberately.** `mock.ts`'s `update_body` throws the same
  conflict the server does, because a mock that quietly accepts a write the backend would
  refuse is how the UI's rejection path stays untested until a user finds it.
- **The mock can drift from the real contract silently.** `mock.ts` returns `… as T`,
  which casts the type check away — so it kept a top-level `restic_repo` long after restic
  became per-vault, and `tsc` said nothing. `backup_status` now builds a typed
  `BackupStatus` first; the other arms are still bare casts. If a UI test passes against a
  shape the Rust doesn't send, this is why.
- **Auto-commit is best-effort; commits can lag** (audited 2026-07-17, half-fixed
  2026-07-18). `scheduleCommit` debounces 5s and every GUI write reaches it (4 App call
  sites + `onsaved` from NotePanel's five write paths). **No longer silent, and no longer
  default-vault-only**: it commits *every* vault (it used to call `commit()` with no vault
  argument, so on a multi-vault install exactly one repo had a history) and it states the
  first failure in the notice banner instead of `.catch(() => {})`. What is still true: the
  timer is a browser `setTimeout` that **dies with the tab** — and with `FM_AUTO_SHUTDOWN`
  closing the tab *is* how you quit, so "edit, then close" can skip that commit — and
  **`fm-cli`/Vim writes never commit** (no `fm commit` subcommand). Nothing surfaces "you
  have uncommitted edits". **And since 2026-07-18 a Vim edit is never committed by us at
  all**: `commit_all` stages exactly the paths `put`/`delete` recorded, so a note you are
  hand-editing is not swept in mid-sentence — the flip side being that it is not versioned by
  the app either, and is yours to commit. Files are still never at risk (atomic temp+rename);
  what lags is *our* commits of *our* writes.
  So: **files are never at risk; commits can lag.** Don't restate this as "history is
  always safe" — it isn't. Also, the spec (`MASTERPLAN.md:350`) says "500 ms→disk,
  30 s/blur→commit": the code is 5 s with **no blur handler**, and `MASTERPLAN.md:391`
  still lists auto-commit as *not built* while `:426` lists it as shipped.
- **A backup destination may be local and that is not an error.** A git remote can
  be a path/`file://`, and `FM_RESTIC_REPO` is a bare path when local. `reachOf`
  (`destination.ts`) classifies both; the panel must keep saying which. Never
  report a local destination as "off this machine".
- **Updating is a manual step, and three parts of it are only as good as the user's care.**
  The archive ships `Update from an older folder.{sh,command,bat}` (`decisions.md#toolchain`), and
  what it cannot do is worth knowing. **The sibling search is a convenience, not a guarantee**: it
  looks one directory up for `formicaria-*` folders with notes, so an old folder kept somewhere
  else is found only when dragged onto the script. **Vaults outside the app folder lose their
  registration** — `vaults.json` is not copied because it stores absolute paths, so the script
  lists those vaults and the user re-adds them; the notes are never touched. **The `.md` merge
  driver is stale until the next commit**: `.git/config` holds an absolute path to the `fm` binary
  beside the old folder's executable, and `ensure_repo` re-points it (or `clear_merge_driver`
  unsets it) the next time `commit_all` runs. And the **Windows `.bat` has been executed by
  nobody**, like `formicaria.vbs` before it.
- **A self-hosted remote may accept attachments larger than the ceiling, and there is no way to
  say so.** `GIT_ASSETS_CEILING` is 100MB decimal, chosen just inside GitHub's 100 MiB wall
  (`decisions.md#vault`) — but Gitea, GitLab and a plain SSH remote have no such rule, and a user
  running one is refused a limit their host would have taken. Accepted deliberately: one
  documented constant beats a second `vault.json` key for one audience, and the restic tier
  carries attachments of any size. The reversal condition is in the decision entry. Note the
  number lives **twice** — `crates/fm-core/src/descriptor.rs` is the authority,
  `ui/src/lib/size.ts` mirrors it so the form can warn first, and `ci/checks.sh` fails when they
  disagree.
- **The restic tier's coverage is narrower than "the vault", and nothing in the code says it
  twice.** `backup()` takes the notes dir + `blobs/` only, so `views/`, `themes/`, `manifest.json`
  and `vault.json` — all vault-root files — are in **git only**. A user restoring from restic alone
  gets notes and attachments with no saved views, no theme and no history. Stated in
  `docs/src/user/backup.md` as of 2026-09-02; if the snapshot's path list ever changes, that page
  is the thing that goes stale.
- **Board column *and card* order are client-side, and column reorder is currently inert
  in the pane workspace** (`localStorage['fm-board-order']`
  and `['fm-card-order']`, both keyed by group-by; card order additionally by
  column value) — view preferences, per-browser, **not** in the vault, so they
  don't sync across machines. Intentional; the vault-side `.view` file would
  change that (still deferred). Column DnD is mouse-only (like card DnD).
- **A `.view` file cannot be *edited* from the UI — created and deleted, yes; re-filtered, no.**
  `save_view` (2026-08-28/29) writes a renderer, a group-by and at most one tag; "Delete view" is
  wired as of 2026-08-30. **Changing what an existing view filters is still not possible from the
  app**, and that is deliberate — a UI over the nine-predicate grammar is a query builder, rejected
  twice (`decisions.md#ui`). A hand-written filter richer than one tag is refused rather than
  flattened. Whoever revisits this: the words for the filter already exist
  (`views::describe_pred`), which is most of an editor's read side. **Rename landed 2026-08-30** as
  its own command (`views::rename_view`) precisely because save-then-delete never trips the
  refuse-don't-flatten guard and would silently destroy a hand-written filter.
- **The caret-anchored `/` menu is unverified in headless.** `caret.ts` measures
  with a mirror div, and **jsdom has no layout** — `caretXY` returns zeros there,
  so the menu degrades to the editor's top-left and the tests can't see the real
  placement. Only a real browser proves it; re-check by eye after touching the
  editor's font/padding, since the mirror clones exactly those properties.

- **Whiteboard (Excalidraw) caveats.** (1) Fonts are self-hosted (`copy-excalidraw-fonts.mjs`,
  build-time; `index.html` sets `window.EXCALIDRAW_ASSET_PATH`) so nothing phones home; Xiaolai
  (13 of 14 MB, CJK) is skipped, so CJK whiteboard text falls back to a system font. **Durable
  lesson: a deferral justified by a single number deserves the number re-measured** — the "~14 MB"
  that deferred this was one font; everything else was 362 KB. (2) The canvas renders only in a real
  browser, so
  it's **unverified in headless CI** (build, code-split, and the board round-trip
  are tested; the visual editor is not). (3) A board **embedded** in a note is a still picture
  since 2026-12-19 (`boardPicture.ts`), not a canvas to draw on in place: pressing it opens the
  board. Chinese, Japanese and Korean words in it have the system's letters, as on the board. A web
  page frame on a board is an empty frame in the picture. In the phone app a board changed by a sync
  while its note is open is drawn again when the note is next opened (there is no change stream there).

## Self-update: run for real on a phone and on Linux (2026-09-11)

The app can check, download, verify and install, and on the desktop go back (`decisions.md#toolchain`).
What stands between that and everyone relying on it is not one gap but several, of different kinds.

- **The first real updates have run.** On a test phone (Android 16), 0.5.2 to 0.5.3 through
  Android's installer: the vendor's system made the permission screen wait ten seconds, then scanned the app twice,
  and the app ran. On Linux, the real downloaded 0.5.2 folder took 0.5.3 in place and went back, each in
  about a second, with every note file byte-identical both ways and the declined version not offered
  again until *Check now*. Driven through the routes Settings uses, not by clicking.
- **Releases are signed from v0.5.2**, and both published signatures verify against the listed key.
  **The keys have one copy each, on the maintainer's laptop**: until the signing key has an offline
  backup and the recovery key has left that machine, one lost laptop strands every installed copy.
- **A failed `manifest-sign` still publishes the release, unsigned.** Re-run the failed jobs; do not tag
  again (`decisions.md`, *a failed signature is re-run, not re-tagged*). The step's annotation says which
  of five things went wrong.
- **A copy older than 0.5.2 cannot update itself.** On the desktop the rescue lives in the launcher, so a
  folder gains it only by being updated once — `FM_LAUNCHER` unset refuses; on a phone the updater must
  already be in the installed APK. Such a copy takes one update by hand.
- **The check shares GitHub's allowance of 60 API calls an hour per internet address.** It asks
  `api.github.com/…/releases/latest` without signing in, so every device and script behind one address
  draws on the same 60. Once a day per device rarely reaches it; a campus network, or a release being
  watched from the same machine (2026-09-11), can — and then *Check now* says it could not look. The
  `github.com/<repo>/releases/latest` redirect names the newest tag without that limit.
- **The commit before a restart can set up git in a vault that had none.** `settle` commits so there is a
  restore point, and a vault that has never been committed gets its `.gitattributes` and `.gitignore`
  then — the files any first backup writes. A fingerprint of `vault/` across an update shows them; the
  notes themselves are untouched.
- **Nothing here has run on Windows or macOS** — the same standing caveat as `Start formicaria.vbs`. The
  zip extraction *is* checked against the published Windows archive.
- **Going back is desktop-only**, by necessity: Android installs an older version only after an
  uninstall, which deletes the notes kept inside the app.
- **iOS has no update rows at all.** Notify-only is possible and unbuilt.
- **A version that is subtly wrong and noticed late** has no way back once the next update supersedes
  its backup; past that point going back means downloading an older release by hand, which
  `discard_an_index_from_the_future` makes safe.
- **The trust residual:** a CI-held signing key defends against transport tampering, not a compromised
  repository or pipeline.

## Popups on an engine without a top layer (2026-09-11)

- `ui/src/lib/popup.ts` lifts every popup into the browser's top layer (the Popover API). Where the API is
  missing — iOS before 17 — a popup is still measured, placed and capped to the screen, but it stays inside
  its pane, which is a size container and clips, so a tall menu near a pane's edge can be cut off there.
  Android's WebView, current desktop browsers and iOS 17 and later all have the API.

## Reading a published calendar — what the parser can and cannot tell you (2026-09-12)

`fm_core::events` reads iCalendar, RSS/Atom and embedded `schema.org/Event` JSON-LD. It is pure, it
has 28 tests, and **nothing is wired to it yet** — no fetch, no command, no surface. These are the
durable limits, not a to-do list:

- **A UTC (`Z`) timestamp with no caller-supplied zone keeps its day and loses its time.** This is
  deliberate, not a gap to close by guessing: reading `10:30Z` as 10:30 wall-clock shows a Singapore
  event eight hours early. `parse_ics` takes your zone (`fm_core::zone`, 2026-10-23) and then reads
  both `Z` and `TZID` times on it; `parse_feed` still takes a fixed offset.
- **An RSS `pubDate` is never read as the event's date, so most RSS items arrive undated.** `pubDate`
  is when the listing was posted. Only `<ev:startdate>`/`<dc:date>` are read. So a plain events RSS
  feed is good at saying *that* something exists and bad at saying *when* — a real property of the
  rung, not a parser defect. `EventRecord::is_dated()` is how a caller sees it.
- **No timezone database, and none needed.** A `TZID` is not resolved: the wall clock the publisher
  wrote is carried across verbatim, because `Stamp` is naive by ruling. A consequence worth knowing:
  we therefore *cannot* detect a local time that does not exist (spring-forward) or happens twice
  (fall-back). We also cannot be wrong about one, because we never convert.
- **`RRULE` is not read at all.** A recurring `VEVENT` yields its first occurrence only. schema.org
  requires separate `Event` objects for recurrences, so that rung is unaffected.
- **Rung 4 — a page with no feed — is not built**, and it is the only rung that would need the model.
  That is where the remaining coverage is: see `outstanding.md` §2.15.
- **Singapore's institutions publish nothing machine-readable** (probed 2026-09-12: National Gallery,
  Esplanade, Gardens by the Bay, Singapore Art Museum, VisitSingapore, NTU, SMU, **and Catch.sg**, the
  government-backed arts aggregator; NLB/NHB/Science Centre answer `202` with an empty body; SISTIC
  `403`; NUS is behind Imperva). So the arts-and-museums category is thin here however good the
  parser is. What works: the Luma city feed, Meetup group feeds, Localist campuses, WordPress venues.
  Berlin, by contrast, has a city-government events RSS feed and a museum aggregator with clean
  JSON-LD. Re-verify before trusting this paragraph — it is an external fact with a date.

## Meetings from your own calendar — Phase 1's limits (2026-10-09)

Settings → Calendars (`fm-serve/src/calendar.rs` → `calendar_sync` → `fm_core::calendar`). Tested
hermetically, and **run on a user's real Google calendar on 2026-10-09**: meetings landed in the
Agenda. A *move* seen end to end on a real feed is still to be confirmed (Google's feed lags).

- **Repeating meetings: a subset of `RRULE`** (`fm_core::recur`, 2026-10-09): `DAILY`/`WEEKLY`/
  `MONTHLY`/`YEARLY`, `INTERVAL`, `COUNT`, `UNTIL`, `WKST`, `BYDAY` (ordinals for monthly),
  `BYMONTHDAY`. Anything else (`BYSETPOS`, `BYMONTH`, `HOURLY`, …) is refused, shows its first date
  only, and is counted as `repeating`. Occurrences are laid out 60 days ahead, one note each.
- **A shifted series leaves its old dates marked, not moved.** Moving a series from Tuesday to
  Wednesday gives new Wednesday notes and tags the Tuesday ones `cancelled`; anything written in a
  Tuesday note stays there rather than following the meeting.
- **A deleted meeting note comes back** at the next read while the event is upcoming: identity is the
  note's own `ics_uid`, and there is no per-machine "dismissed" list. Tagging is the workaround.
- **Times move only on a `SEQUENCE` bump.** A publisher that changes times without bumping it (rare;
  Google bumps) leaves the note at the old time. Deliberate: without the bump we cannot tell the
  publisher's change from the person's own edit.
- **Your zone, not a fixed offset, since 2026-10-23** (`decisions.md`, *a time written in another
  zone is moved onto yours*). A `TZID` time is converted onto it, a series week by week; a `TZID` the
  zone database does not know (Outlook's Windows names, a custom `VTIMEZONE`) is still carried as
  written. A note made before 2026-10-23 from a foreign `TZID` keeps its old time until the event's
  `SEQUENCE` moves (the rule above).
- **Each device shows everything on the app's clock** (2026-10-24, Settings → Clock: Automatic =
  the system's zone, or a chosen one): the vault's clock is `vault.json`'s `notes_time_zone` when
  stated, else its **first commit's offset** — a fixed offset, so a vault begun where clocks change in
  summer is an hour out half the year until it states a zone. A vault with no commits converts
  nothing. Limits: an Automatic clock follows a laptop's change of zone within five minutes
  (`jiff`'s cache) plus one `ping`; a process started with `TZ` never follows the system; a paired
  tablet sees the host's clock. **Not yet:** email headings and `mail_last` are still text on the
  clock in force when they were read in (0.20, `time-zones-audit-2026-10-24.md` §6.3). The assistant
  (Myrme 0.10, contract 1.8) reads this clock — `/api/clock`, `VaultAccess::clock` on the phone —
  and never its process's own; it proposes starts as moments and remembers them so. The internet check (Settings → Clock) only warns, and
  only once a request the app makes anyway (Gmail, a calendar, the update check) has answered.
- **On opening, then every 5 minutes, while the app is open** (an unchanged feed is skipped by its hash). There is no daemon (a ruling). Google's secret feed itself lags
  the web UI by hours.
- **Desktop only.** The phone shell has no reader; the section is hidden there and on a paired device.
- **A one-off meeting deleted in Google is not marked.** Google drops it from the feed rather than
  marking it cancelled, and only repeating series mark their missing dates. Its note stays, at the
  old time, until the person removes it (`outstanding.md` §2.16 item 1).

## Gmail, read-only — Phase 2's limits (2026-10-09)

Settings → Mail (`fm-serve/src/mail.rs` → `mail_sync` → `fm_core::mail`). Hermetic tests only;
**run on a user's real Gmail on 2026-10-09** (a label, four conversations; the exchange in each
note, invitations made meetings).

- **A sign-in every 7 days** while the person's Google Cloud project is in testing (Google's rule).
  Nothing is read meanwhile; since 2026-10-16 Collaboration shows a red *Mail stopped* card with the
  sign-in, and both it and Settings link the remedy — **Publish app** after filling in Branding with
  the website's home, privacy and terms pages (manual, *Stop the weekly sign-out*). Whether Google
  accepts `formicaria-org.github.io` as the authorized domain has not been seen done.
- **`seen` grows without bound** in `gmail.json` (one id per message read). Fine for a labelled
  mailbox; a label with tens of thousands of messages would make the file large.
- **Conversations get no tasks or summary yet.** That is Phase 3 (the assistant), which reads the
  conversation note itself (`decisions.md`, *the email exchange lives in the conversation note*).
- **A message appended while the note is open in the editor** makes the editor's next save a
  lost-update conflict (the body's hash moved), handled like any other concurrent edit.
- **Quote trimming is pattern-based** (English/Italian/Chinese Gmail and Outlook, Apple Mail, `>`
  runs, an "On … wrote:" wrapped onto two lines). An unrecognised client's quoted history stays in the
  note — longer, never lost; a note already written keeps what it had.
- **Desktop only**, like the calendars. The section is hidden on the phone and on a paired device.
- **The return address assumes `127.0.0.1`.** Google allows any loopback port for a desktop client,
  but formicaria opened at a LAN address cannot sign in. The panel says to open it at 127.0.0.1.

## Meetings found in email — the assistant's pass, limits (2026-10-09)

Myrme's `fm-agent-run/src/meetings.rs` → `fm_agent::meetings`; proposals via `create_proposal` `props` and
`propose_note`. Hermetic tests, plus the ignored `live_meetings` harness run against `qwen3-vl-4b` on
a user's real conversations (2026-10-15, 2026-10-16; the cases are never kept in the repo).

- **A quote the model shortens with "…" is checked piece by piece** (2026-10-16): every piece must be in
  one email as written, and the piece with a figure stands as the quote. A quote stitched from two
  different emails is still dropped (*"1 left out"* in the verdict).

- **The date is Rust's, from the quoted sentence** or the same email before it; the model only points
  at the sentence (it translated and invented day words when asked to copy them; `decisions.md`).
  A sentence whose date is in a *different* email ("as agreed, see you then") finds none and is
  dropped.
- **Day words it does not read** are dropped, not guessed: "la settimana prossima", "a fine mese",
  "after the holidays", ordinal weekdays ("il secondo martedì"). A weekday names the *next* such day
  after the message was sent; "giovedì prossimo" is read the same as "giovedì".
- **"Today" is the day on your zone** since 2026-10-23 (Myrme reads it from `/api/calendars`, or the
  computer's own); UTC's only where neither can be read.
- **A meeting time is moved onto your zone only when the email names its zone right after it**
  ("10am Berlin time", "15:00 CET", "3pm UTC+2", "alle 10 ora italiana"). "10am your time", or a time
  with nothing after it, stays as written — the writer's clock cannot be known. A range's end that
  lands on another day than its start is dropped.
- **A call-off or a move counts only from an email that arrived since the last read** (2026-10-15,
  `meetings::plan`). On a first read, or after a change of rules, nothing counts as new: a meeting
  is then moved only when its old time is gone from the model's answer, and marked cancelled only
  when the call-off is in the conversation's **last** email and that email fixes no other time.
- **"Agreed" is not read.** The box names who wrote the sentence and when; whether the other person
  has answered is for the person to see (the model's own `agreed` was wrong on real mail).
- **A conversation's title is asked once** (2026-10-15). The role is the model's reading of the
  emails — plausible, not always exact ("Project partner" for a student); the review's Title field is
  where it is put right. A conversation with several outside people is titled after one of them.
- **A place is only what the model reports**, copied exactly from some email of the exchange; a
  vaguer word never replaces a link. There is no link extractor of our own (`decisions.md`).
- **Each conversation the label chooses is opened when it changes** (`historyId`), one request per
  changed conversation per read; a label over thousands of active conversations would make a read
  slow, not wrong.
- **A moved further meeting is proposed as a new note.** Only the conversation note's own meeting is
  moved; a linked meeting note whose time changes gets a second proposal, and the old note stays.
- **The pass's memory is per machine** (`<runtime>/mail-meetings.json`). On another computer the same
  conversations would be read and proposed afresh.
- **Body over 12 000 characters**: only the tail is given to the model (the final arrangement is
  there). A meeting fixed only near the start of a very long exchange can be missed.

## Undo, Recently deleted and Back — limits (2026-10-09)

`undo.svelte.ts` (session stack), `deleted_notes`/`restore_deleted` (git history), `nav.svelte.ts`.

- **Undo is per session and per device.** Closing the app empties it; a deletion is still in
  Recently deleted, but a changed date or tag can then only be set back by hand.
- **Recently deleted sees only what was saved to history.** A deletion from the last few seconds,
  before the auto-save, is reachable through Undo; once the session ends before that save, the note
  is gone. Rare, and the same window as any unsaved write.
- **Not undoable:** proposals, getting their changes, backups, imports, merges, a reply in a
  discussion, a copy to another notebook (it has its own Undo strip). The ↶ menu names only what it
  can undo.
- **Typing in an open note** is undone from the ↶ menu a change at a time while the note is open
  (2026-10-17); typing goes before a property changed during the same session, whatever the order.
  Unverified on the phone.
- **A whiteboard's drawing** is undone by the whiteboard's own undo; the app's Ctrl+Z is
  deliberately off inside it.
- **Back and `tiled`**: Back re-focuses the window you came from; it does not re-open a window you
  closed and then reopened elsewhere in the grid. In `single`, which is the default, it walks
  exactly what you saw.
- **Search typing is not history**: a search window is one place, however many queries you type.

## Where the caret is — a browser cannot stand in for the phone (2026-10-11)

- **A desktop browser has no text zoom**, and Android's WebView has one (the phone's *Font size*
  setting). Anything that copies a computed font size onto another element is right in every
  measurement made here and can be wrong on the phone. (The textarea's `caretXY`, which was, went
  with the textarea when the one editor arrived on 2026-10-11, `9f62c72`.)

## The quick row above the keyboard — limits (2026-10-11)

- **First seen on a user's phone on 2026-10-11, and it was under the keyboard.** The browser
  check had simulated a keyboard and **no navigation bar**. `--kb` is the keyboard *beyond* the
  navigation bar, so with the bottom bar hidden the note's last `--safe-bottom` (47px there) was
  covered, which is the whole row. Fixed by `.body` paying that strip while the bar is hidden;
  `ci/checks.sh` keeps the two rules together. **The owner confirmed the fix on the phone** the
  same day, before v0.6.5 was tagged. iOS remains unverified.
  **Trap:** when simulating the Android keyboard, set `--safe-bottom` as well as `--kb`.
- **Released in v0.6.5.**
- **The app's bar hides while a note is typed with the keyboard up**, and comes back when the
  keyboard goes. It relies on CSS `:has()` (Android WebView 105+, iOS 15.4+); on an older engine the
  bar simply stays, as before.
- **"Discussion" sits between the text and the row**, because the row is the pane's bottom edge and
  the discussion is part of the pane.
- **The record button needs the microphone permission**, the same as *Record audio* under the ＋.

## The APK is not registered with Google's developer verification (2026-10-24)

A phone warned that the v0.17.0 update was not safe. The APK is not at fault: v0.14.0 → v0.17.0
carry the same certificate (`android/signing-certificate.sha256`), an identical manifest apart from
the version, and the same native libraries. Two Google systems can say this, and they need different
answers:

- **Developer verification** (enforced from 2026-09-30 in a first set of countries, worldwide in
  2027): an unregistered package cannot be installed **or updated** on a certified device without the
  "advanced flow" or `adb`. The warning names an *unverified developer*. **`dev.formicaria.notes` is
  not registered.** Registering is the owner's step, not a code change: an Android Developer Console
  account (full distribution — a fee and a government ID; limited distribution is capped at 20
  devices, no use for a public download), then *Packages* → the package name → the SHA-256 in
  `android/signing-certificate.sha256`. An already-installed package may also have to prove the key:
  the console hands out a snippet for `assets/adi-registration.properties`, and an APK signed with
  the release key and carrying it is uploaded. **That file has to be added by the build** — `gen/` is
  regenerated, so it belongs in `ci/android-inject-service.sh` like everything else the build adds.
- **Play Protect's scan** (*Unsafe app blocked*): a verdict on each new APK from a developer Google
  does not know. Cleared in 0.24.5 by dropping the start-at-boot and alarm side of reminders
  (*Play Protect calls the APK harmful*); the app no longer installs other apps either (0.24.4).
  Registration gives Google a known developer; this repo has no evidence that it clears this alone.

Which of the two the phone showed was not recorded. Read its exact wording before acting.

## Signing a phone build locally (2026-10-09)

> **Restored 2026-10-30.** The file holds its four lines again, recovered from the `ANDROID_*`
> secrets by the one-off `key-recovery.yml` (`decisions.md`, 2026-10-30, *the app key's password,
> recovered from the GitHub secrets*; the workflow is deleted). What follows is how it broke, and
> how to restore it if it breaks again.

On the owner's machine, `~/.config/formicaria/android-release.properties` held a byte-copy of the
keystore instead of its four lines. It was overwritten on 2026-09-09. Since then a local
`pixi run -e android android-release` builds and aligns, but `apksigner` fails silently (its stderr
goes to `/dev/null`) and the APK is **unsigned**. The phone refuses an unsigned or differently
signed update without an uninstall, which would wipe the app's data.

- **To restore it:** `pixi run -e android sh ci/android-signing-setup.sh`, run by the owner in their
  own terminal. It asks for the store password, alias and key password (the GitHub secrets'
  values), checks them against the keystore with `keytool`, and only then writes the file, owner-only.
- **The short way, once its token exists:** `pixi run -e android phone-test`. It starts the
  `android` build, waits, downloads the APK, checks the certificate, saves what is on the phone and
  installs. `sh ci/phone-test-setup.sh` stores the token (`decisions.md`, 2026-10-11); or the owner runs it
  with `FM_PHONE_TEST_GIT_LOGIN=1` to use the login git pushes with. Not yet run end to end.
- **By hand:** run the **`android`** workflow on
  `main` (since 2026-10-11; before, the whole of `release.yml`). It is the file the release itself
  calls: it builds and signs with the official key, publishes nothing, and leaves an `android-apk`
  artifact.
  Download that, then install it by cable with `adb install -r` after checking the certificate
  against `android/signing-certificate.sha256`. Used for v0.6.3. A test build made from **v0.6.5 or later** can
  update itself to a published release from Settings (`decisions.md`, 2026-10-11: the 2026-10-09 fix
  covered the check and missed the download). **Not yet seen end to end on a phone**: it needs a
  test build older than a published release. The desktop's equivalent was seen on 2026-10-11 (below).
- **The `android` workflow runs both ways** (2026-10-11): by hand, and called by `release.yml` for
  v0.6.5, whose page has the signed APK.
- **A test build made before the release after v0.6.5 has no floor.** It can be offered an older
  release it remembers, and Android then refuses the install as a downgrade (*"App not installed
  as package appears to be invalid"*). **And it cannot be asked to look again**: in v0.6.5 and
  earlier, *Check now* exists only in the "up to date" state, so an offered version has nothing
  beside it but *Get*. Both are fixed after v0.6.5 (*Check now* stays beside an offer, with when it
  was found); for such a copy the way out is the cable. Automatic checks being off is what let the
  remembered version go stale.
- **Android's own sentence for an older package is the one for a corrupt file** (*"App not
  installed as package appears to be invalid"*). After v0.6.5 the app's installer bridge checks the
  `versionCode` first and says so in Settings instead. The Kotlin compiles in a local build; the
  message itself has not been seen on a phone, since nothing offers an older release any more.
- **Not fixed:** a download that is *ready* keeps its old name if a newer version appears, so
  *Check now* is not offered over it; restarting the app clears it. Fixed for later builds (`decisions.md`, 2026-10-11, *a test build is
  never offered a release older than the one it was built on*).

## The editor — where it stands (2026-10-11)

Decisions: `decisions.md#ui`, *the editor renders as you write, and the text is still the file*
and *there is one editor*.

- **One editor: `LiveEditor.svelte`**, CodeMirror, drawing what `editor/preview.ts` (pure,
  tested) says: headings, bold, italic, struck, inline code, highlight, coloured text, links as
  their words, bullets as dots, tick boxes that can be pressed, quotes, code blocks and rules.
  The line the cursor is on shows its marks. The note panel reaches it only through
  `editor/handle.ts`.
- **Since 0.10.0 it also draws pictures, recordings, embedded notes and formulas** once the cursor
  leaves their line (`editor/livePreview.ts`, through the reading view's own renderer). **Not drawn
  yet: diagrams, tables, callout badges** — they show as their Markdown while editing.
- **On a user's phone since 2026-10-11, and shipped in v0.6.9.** A build of `2649ef4` was
  installed by cable and the owner reported *"it works"*. Which of the things on the list were
  tried (suggestions and autocorrect, the quick row, a tap landing on its word, the caret above
  the keyboard, a tick box, a link) was not said. **There is still no fallback**: the textarea
  editor is gone, so a fault found later on a phone is fixed in this editor or not at all.
- **Seen in Firefox and Chromium on the desktop** (Firefox is the owner's): a click opening the
  editor on the clicked word, typing, the format options, the slash menu, a link followed and
  edited, a tick box.
- **Size**: about 306 kB (100 kB compressed), now part of every note that is edited.
- **Trap: every position is an index into the text only because `\n` is declared the one line
  separator.** Remove that line and CodeMirror counts `\r\n` as one position, and every caret
  the panel sets lands early by the number of Windows line endings above it. It is also what
  keeps a note's own line endings: this editor does not rewrite them, as the textarea did.
- **Trap: the panel's key and drop handlers must stay ahead of the editor's own**
  (`Prec.highest` in `LiveEditor.svelte`). Behind them, Enter on the slash menu starts a new line.
- **Trap: "is someone typing?" has one answer, `isTyping` (`ui/src/lib/typing.ts`).** The editor
  is not a text box; asking about `TEXTAREA` by hand is how a bare *c* opened a new note.
- **Trap: in tests the editor's element answers to `value`, `selectionStart` and
  `selectionEnd`** (`test-setup.ts`). In the app it does not. A test that passes by setting
  `value` is driving the real editor; app code that reads `.value` from it gets nothing.
- **Trap: a test cannot set a selection by changing the page's selection.** The editor listens
  for the real thing. The browser check drives the mouse.
- **Not tested any more: the line being written coming above the keyboard.** That test measured
  a textarea. Phone only.

## Settings by category — traps (2026-10-11)

Decision: `decisions.md#ui`, *Settings shows one category at a time*.

- **Trap: a test that asks for a control by role does not see a hidden category.** Sections stay
  mounted and are hidden; `getByRole` skips hidden elements, `getByText` does not. A test opens
  the category it is about (`category:` when rendering the panel) or it times out after five
  seconds with nothing wrong on screen.
- **Trap: text hidden by styling is still part of an element's name.** The Settings heading held
  the open category's name for narrow screens; by name it read "SettingsLook" and a test of the
  Back button failed on GitHub (2026-10-11). Anything inside a heading or a button that is there
  for one screen size needs `aria-hidden`, or a place outside it.
- **Trap: a section's category is in the markup (`data-cat`), not in a list.** A new section
  without one is never shown in Settings and never found by search, silently.
- **Search matches a whole section, not a row**, and only knows the other words a section lists
  for itself (`data-words`). A word nobody listed finds nothing.
- **The whole actions list opens only from its shortcut.** On a phone it cannot be opened.

## Backing up by itself — limits (2026-10-11)

Decision: `decisions.md#sync`, *formicaria backs up by itself*.

- **It never ran on Android until 2026-10-17.** `isRemote()` read the phone's `tauri.localhost`
  as a paired tablet, so `autoBackup` returned on every tick; a user's phone held 46 changes
  (11–16 Oct, a new note among them) while still *getting* the laptop's. Fixed in `remote.ts`;
  `asPhone()` now serves from `tauri.localhost`, so every phone test sees the real address.
  **Not yet seen on a device.** The same check had hidden the switch, Settings' backup half,
  *New vault…*, moving a vault and the food settings on the phone — all shown there now, first time.
- **The wiring is tested since 2026-10-17.** It sat behind `import.meta.env.PROD`, which no test
  build sets, so no test had ever run it; now `runsByItself()` (`autoBackup.ts`) is a switch a test
  turns on, and `App.autoBackup.test.ts` runs the whole app on the phone and on the computer and
  expects a send with no press — the phone case fails with the `isRemote` bug put back. *Getting*
  by itself (the `remotePoll` effect) is still behind `PROD` and untested.
- **To try it between devices by hand: `pixi run collab-lab start`** (`ci/collab-lab.sh`) — Ana on
  two devices, Ben on a third, each a real `fm-serve` on its own port, sharing a bare repo under
  `~/.cache/formicaria-lab`; `checklist` lists the scenarios, `status` shows what each has not sent
  or got. **Limit:** "ana-phone" is a browser tab with real git, not the Android shell or libgit2.
  **`collab-lab smoke` runs in every release** (`desktop.yml`, Linux, after the build): a throwaway
  lab on ports 8811–8813, both directions and both people, then deleted. It checks the shared vault
  through the Back up commands, not the app's timers — `App.autoBackup.test.ts` covers those.
- **Trap the lab hit: a second device's own `.gitignore` blocks its first get.** Opening a vault
  writes `.gitignore`/`.gitattributes`; if the copy it was cloned from lacked them, the first get
  refuses ("untracked working tree files would be overwritten by merge"). A real first backup sends
  them, so this needs a hand-seeded repo — but the app then says only *could not get changes*.
- **Only while the app is open.** A phone in a pocket sends nothing; the backup made on leaving is
  best effort, and Android may stop the app first.
- **The phone learns of incoming changes when it comes back** — at once after half a minute away
  (`RETURN_AFTER_MS`, since 2026-10-17), otherwise at most every five minutes on focus
  (`remotePoll.ts`). The desktop also polls every 45 s.
- **Since 2026-10-17 a stuck or failed send is shown** (`unsentVaults`, the *N not sent* chip):
  the last automatic try failed, or changes have waited over ten minutes with the switch on.
  **Limit:** the attempts are kept in memory, so a failure from a previous session shows only
  through the ten-minute reading, not with its reason.
- **An open note takes arriving changes only when it holds nothing unsaved** (`NotePanel`,
  `takeWhatArrived`). With unsaved text the old behaviour stands — both versions in the editor.
- **No send when a desktop window closes.** A browser cannot hold a tab open for three round trips;
  the next opening sends. **Android's leaving send is unverified on a device**: `WebView.onPause()`
  does not pause JavaScript and the `DATA_SYNC` service runs, so it should finish.
- **Trap: the switch is per device and lives in the browser's storage.** Clearing site data, or a
  new browser profile, turns it back on.
- **Trap: typing in any field holds the tick off**, including the search box. Leaving a note,
  leaving the app, coming back and starting to edit are not held off (2026-10-17).
- **A release older than this one does none of it.** A device still on 0.6.6 sends only on a press.

## Updating on the desktop — what is proven and what is not (2026-10-11)

Decisions: `decisions.md#toolchain`, the two entries of 2026-10-11 on testing the published files
and on a copy built from source.

- **Proven on Linux, with the published files:** 0.6.5 found 0.6.6, downloaded it, restarted as it
  and went back, with a note unchanged (`pixi run update-test`). And a user's own desktop, a
  copy built from source, installed 0.6.6 from Settings, started from its icon.
- **macOS and Windows updated themselves for the first time on 2026-10-11**: the v0.6.7 release
  ran `update-works` after publishing, and 0.6.6 reached 0.6.7 and went back on all three desktop
  systems, on GitHub's machines. Nobody has yet done it by hand on a Mac or a Windows computer,
  where the launcher a person double-clicks is involved and the test's own variables are not.
- **In 0.6.6 and earlier the page says *restarting* for ever.** The update has finished; the page
  never looked. Fixed after 0.6.6: Settings asks until a different version answers and reloads.
  A copy on 0.6.6 meets the old message once more on its way to the next release.
- **A copy built from source installs only when started from its icon** (`packaging/formicaria.sh`,
  which is Linux). Started with `pixi run app` or `cargo run` it gives a reason instead. There is
  no developer launcher for macOS or Windows.
- **Trap: `pixi run build` undoes an installed release.** By design: the launcher runs whichever
  is newer, the build or the install, and removes the install when the build wins. Do not rebuild
  while testing an installed release.
- **Trap: the installed release still uses the checkout's `agents/`** (models, runtime, catalogue),
  because the launcher starts in the checkout. A released program is then reading a catalogue from
  source that may be newer than it.
- **The end-to-end test sets the launcher's variables itself.** It does not run
  `Start formicaria.*` or the developer launcher, which open a browser; their rescue is rehearsed
  separately in `ci/checks.sh`, with fake programs.
- **Trap: a green `update-works` may carry a "not run" warning.** GitHub rations the release
  listing per address, and its build machines share addresses on every system. A release up to
  0.6.9 asks that listing; when refused (403), the test asks again for five minutes and then
  reports NOT TESTED for that system instead of failing. Read the run's warnings before taking
  green to mean all three updated. From the release after 0.6.9 the app asks the release page
  first and this stops happening.
- **A release cannot be tested before it is published.** `update-works` runs after `attach` and
  can only go red afterwards. A red one means the previous version cannot reach this one from
  inside the app, and the remedy is a fix release.

## A newer assistant model after an update — limits (2026-10-10)

Built the same day it was found (`decisions.md`, *an update offers a newer assistant model*). What
is left:

- **On a computer the new model starts at the next launch**, not at once: `fm-serve` keeps no handle
  on the running assistant (the same reason "off" applies at the next launch).
- **Run on the phone, not on a downloaded desktop app.** The owner accepted the offer on the
  phone before v0.6.4 was tagged (2026-10-11): the old model kept working, the offer appeared, the
  download switched the assistant, and `/transcribe` read a photo. Nobody has yet accepted one on
  a computer running the downloaded app, where the catalogue refresh and the next-launch switch
  are the untested parts.
- **Models never come from GitHub.** A release carries only the catalogue (names, pinned Hugging
  Face revisions, checksums); every device downloads weights from Hugging Face itself.
- **Trap:** the phone's default is `enabled: true`. An update therefore reaches phones whose owners
  never opened Settings; the offer waits there, and nothing tells them outside Settings.

## Trackers — where they stand (2026-10-11)

Phases 1 to 5 are in: the log commands (`fm-app/src/log.rs`), the `totals` renderer and shipped
view groups, the screens, a Settings switch, and the food list (`fm-core/src/pack.rs`,
`fm-app/src/packs.rs`, `ci/pack-foods.py`). What is true today, and what is not:

- **The food list is carried in the app, and has been run on Linux and installed on one Android
  phone.** It is compiled into `fm-app` (3.8 MB compressed, 8.8 MB unpacked) and unpacked to the
  packs folder on first use. The owner used builds of `0ba9894` and `a9b3f02` on his phone on
  2026-10-12 and said the day screen was fine; **whether a search found foods there was not
  said.** **Never run on iOS, macOS or Windows**, where the only platform-specific part is where
  the packs folder is — `config_dir()`, which the phone shells set (`configure_paths`). If that
  folder cannot be written, search fails with a sentence and Settings says foods can only be added
  by name.
- **The four groups, as they stand after the owner used them on his phone** (`decisions.md#ui`,
  the 2026-10-12 entries, of which *after the owner used it on the phone* is the last word;
  `groups-plan-2026-10-12.md` is the plan and is ahead of the code in places). **In:** templates
  carry structure and are inert (`lib/templates.ts`, `thread::is_template`, `tasks_base`), with
  three starters that have a body; the side panel lists the groups first and a built-in view is
  reached inside its group (`lib/spaces.svelte.ts`, the tab strip in `Pane.svelte`, on every
  width); **a phone's bar is the app's own again, and its plus adds to Food or Fitness when a
  view of one is in front and opens the menu of things to make otherwise** (`addsTo` in
  `App.svelte`); Food and Fitness are shown unless a device hides them; Trends draws the one
  value picked from its menu. **Taken out again:** the group's own bar, its list of groups and
  its add sheet (`GroupBar`, `SpacePicker`, `AddSheet`); *Everything* (with the `entries:` and `limit:`
  view keys), the *Weight* view, the ring over the board and the fortnight strips.
  **Gaps this leaves.** A weight is written down from Food → Trends since v0.7.2 (a metric
  with `log: body`, opening `MeasureSheet.svelte`); `AddAction::Body` itself is still reached
  by no shipped view — a vault's own `.view` with `log: body` uses it. The code that lets a shipped view join Library or Tasks
  (`spaces` in `App.svelte`) now has nothing using it. A vault that already added the five
  earlier starters keeps them, bodies empty, the two program ones included.
  **Decided and not done: the Library as the first screen** — a fresh workspace still opens on the
  board. `localStorage['fm-spaces'] = '0'` turns the group chrome off on a device, with no switch.
  In Food and Fitness the plus cannot make a note. A group's tabs are one more row at the top of
  a phone's window.
  **Where a name is written** (so it cannot differ between systems — there is one UI, which
  the desktop serves and the phone's shell embeds): a built-in view's in `BUILTIN_PANES`
  (`panes.ts`, read through `paneLabel`); Library and Tasks in `BUILTIN_SPACES`; Food, Fitness
  and their views in `crates/fm-app/src/shipped/*.view`. Pinned by `lib/names.test.ts` and, for
  the mock backend and Settings, by `tests/log.rs`.
  **Behaves differently from before the groups.** Stepping between the board and the agenda
  re-points the one window, on every screen: the side panel, the phone's view menu and
  the "Open …" actions all list the same places by the same names (`viewTargets`), so none of
  them opens the agenda as a window beside the board any more. A saved board view still shows templates. The starter Task's
  status is the first one the app has seen.   **The owner has seen the build of `0ba9894` on his phone; nothing after it has been seen by
  anyone.** Nothing says yet how a phone's layout should differ from a desktop's inside a view.
- **Recipes** (`decisions.md#data`, 2026-10-11, *a recipe is the sum of what went in*, and `#ui`,
  2026-10-12; `log::log_recipes`, the Recipes tab of `food/LogSheet.svelte`). The recipe's own
  note is an ordinary visible note tagged `recipe`; each ingredient is still a hidden entry
  joined to it by a word. Servings, ingredients and amounts can be changed. **Not built:** an
  ingredient typed in by hand, a cooked weight and so a per-100 g figure for the dish, nutrient
  retention on cooking (the EuroFIR and USDA retention tables are unread), and anything on the
  day screen that marks an entry as a recipe. **Traps.** Deleting the recipe's note from the
  Library — rather than *Remove this recipe* in the sheet — leaves its ingredients behind, hidden,
  and reachable only as files. Copying a recipe's note by
  hand copies its word, and the two then share ingredients. A recipe's note carries no numbers:
  open in the editor it shows its servings and nothing of what it comes to. An entry logged from
  a recipe that was later removed is rescaled from its own rounded numbers when its amount is
  changed. A recipe's notes show in *Recently deleted* one per ingredient.
- **The list is two European tables with a U.S. fallback, and the three do not cover the same things**
  (`decisions.md#data`, 2026-10-11; the account is in `ci/pack-foods.py`). Each key
  has one FAO/INFOODS definition and a table without it has no value there: BLS has no selenium,
  USDA no iodine, and Ciqual has folate (as dietary folate equivalents) for a quarter of its
  foods and vitamin E (alpha-tocopherol) for half. Two differences are left: USDA's protein uses
  food-specific nitrogen factors and its energy Atwater factors, where the European tables use
  the EU labelling ones. BLS foods carry no food group (its 4.0 files publish only a code
  letter). So a day's total of a micronutrient mixes tables, and "from 6 of 8 entries" is the
  only thing that says so.
- **A European food has no household portions**, so its amount is typed or stepped in grams. A
  USDA portion is deliberately never lent to a European food.
- **The same food appears two or three times in a search**, once per table. That is the ruling
  (*together, not merged*), and it is also clutter nobody has yet looked at on a phone.
- **Ciqual's *traces* and *below the limit of detection* are stored as zero.**
- **Updating the list means committing a new 4 MB file.** `pixi run pack-foods` rewrites
  `crates/fm-app/packs/foods.sqlite.gz`; `FOOD_VERSION`, `FOOD_BYTES` and `FOOD_SHA256` in
  `packs.rs` must change with it, and `tests/packs.rs` fails if they do not. BLS is fetched from a
  link that carries a token made when its page is drawn; if that breaks, the archive is fetched
  by hand into `target/packs/src/`.
- **Not seen in an installed build, on a phone, or with a real notebook.** The screens were judged
  in a phone's browser against invented data. The keyboard over the sheet is unverified.
- **Every logged entry still costs the board a read.** Only `Kind` and text reach the index, so the
  `log` exclusion is applied after each entry has been read and parsed. Measured on the owner's
  laptop, release build (`cargo test --release -p fm-app --test perf logged_entries -- --nocapture`):
  `board()` over 1,000 notes takes **6.4 ms**; with 9,000 entries beside them — three years of
  logging — **94 ms**. A fortnight from `log_days` over the same vault is **100 ms**, one pass, and
  the day screen makes one ask. The per-object cost is 1.5x a note's, and the test fails if that
  grows. **Not measured on a phone**, where it is the number that matters. The fix, if a phone says
  it is needed, is a `log` column in the index beside `kind` — a third pushdown; read
  `decisions.md#seams`, *`Kind` is the second predicate that reaches SQL*, first.
- **Two of the three licences were read at the source** (Etalab 2.0 for Ciqual on its dataset
  record; CC BY 4.0 for BLS on its download page). **USDA's is still from memory**: no licence
  sentence was found on its download page.
- **Search ranking is a rule, not a measurement.** A name that starts with what was typed leads,
  then foods as people report eating them, then the shorter name. Tried on a handful of words.
- **`create_notes` checks every note before writing any, and then writes them one after another.**
  A refused value writes nothing. A disk failing half-way leaves the first few behind; the error
  says how many. `Store` has no batch write.
- **`log_recent` reads every entry of the log, of any age,** and counts frequency over all of them.
- **"Today" is the app clock's** (2026-10-24). Two devices on different app clocks will file a
  late-night entry under different days.
- **A vault view named like a shipped one replaces it — also by accident.** A view someone had
  already called `Day` or `Trends` takes the place of the shipped view of that name.
- **Entries are made in the default vault.** The sheet has no "create in"; with several vaults the
  log goes to the first.
- **Training has no exercise list, no best lifts and no kept plan.** An exercise's name is typed
  and offered again afterwards; "the same as last time" is the only template; a best lift per
  exercise would need a grouping `log_days` does not have (`decisions.md#data`, 2026-10-11).
- **A weight, once written down, cannot be changed or removed from its screen.** The line shows
  it; nothing lists the entries. Undo removes the last one; after that it is a note with no way in.
- **A plan reaches seven days ahead.** The day screen's strip ends a week after today, so it shows
  only six days behind it; older days are reached with *the day before*, which re-centres the strip
  from its oldest day. Until 2026-11-13 it did nothing there and no day older than six days back
  could be opened (`App.tracker.test.ts`, *the day before steps back past the strip*).
- **A `totals` view's own keys are documented only in `views.rs`** (`log`, `add`, `span`,
  `metrics` with `role` and `agg`, `slots`, `group`). The user manual describes the screens, not
  the file.
- **Undoing a target change removes the note; the day screen then shows the earlier target.** As
  intended, but each change is its own note, so a person who changes targets often accumulates
  them on the agenda.

## The food list with the Swiss table and other-language names — limits (2026-10-13)

`ci/pack-foods.py` (`read_swiss`), `fm-core/src/pack.rs`; `decisions.md#data`, 2026-10-13.

- **Nothing is translated.** A food is found by a name its own table publishes: *prosciutto
  crudo* finds the Swiss table's and CREA's, not Ciqual's *Jambon sec de Parme*.
- **CREA's table is a snapshot of its website**, read 2026-10-13 (`ci/data/crea-2019.json.gz`,
  made by `ci/fetch-crea.py`): 832 foods. It does not update itself, and CREA publishes no
  file to compare it with. **60 of them have no carbohydrate here** (no starch or sugars line:
  buckwheat, millet, the artichokes); CREA's own figure is in monosaccharide equivalents and is
  not stored. Its sugars, and so its carbohydrate, read up to a twentieth of the sugars high.
  No vitamin A, vitamin E or folate (other definitions); saturated fat is worked out from the
  percentage of the fat it publishes. Its terms do not speak of adaptation: the owner's call.
- **Singapore's database is not carried**: its site forbids every robot (`robots.txt`), and
  nothing was found for it on Zenodo or any open portal.
- **Swiss foods have no folate and no vitamin B6 here**: the table's definitions are not the
  keys'. Their household portions are not published, so none are offered.
- **One Swiss food's reference unit is taken from its Italian row** (the English one is blank).
  The build stops if any other is not per 100 g.
- **More duplicates.** Three tables may each have a banana; they are three measurements and are
  not merged. Nothing lets a person hide a table yet.
- **The carried list is 4.9 MB packed, 11.5 MB on the device** (was 3.8 and 8.8).
- **Not next without work: the UK's table.** Its carbohydrate and sugars are in monosaccharide
  equivalents; the Nordic and Asian tables each need their definitions read the same way.
- **The Swiss database also publishes a density for 126 foods.** Not used: it would be the only
  honest way to turn a millilitre into a gram, and only for those.

## A label read from a photograph — limits (2026-10-13)

`fm_agent_run::label`, `ui/src/lib/food/labelText.ts`, `shot.ts`; `decisions.md#agent`, 2026-10-13.

- **Not on the phone.** Only a model the catalogue marks `reads_labels` is handed a label, and at
  Myrme 0.7.1 that is `qwen3-vl-4b` alone — not the phone's Qwen3.5-0.8B (the 450M before it got 2
  packets of 9); the picture is kept and the form says why it is not read. Nothing here has run on a phone: the phone shell was compiled for Android
  with the change (`cargo check --target aarch64-linux-android`), no more.
- **Never taken through a real camera by me.** Driven end to end in a headless browser at 360
  and 320 px with Open Food Facts' photographs handed to the file input.
- **A wrong figure can pass every check.** The checks catch what does not add up; a fibre of
  2.3 for 1.4 adds up. The person and the packet are the check, and the form says so.
- **Two tables side by side** (Brazil's layout) came back with rows crossed even upright.
  **A table with nutrients as columns** (a Singapore can) ran on and was refused. **Sideways**
  is refused or invented until turned; nothing detects which way is up.
- **Latin script only**, six languages' names for the lines. Vitamins and minerals, polyols,
  alcohol and the ingredient list are not read.
- **A serving printed as 21.5 g** is left out when it is optional and rounded, with a line
  saying so, when the label is per serving: a serving is kept in whole grams.
- **A reading holds a connection to `fm-serve` for up to four minutes** and the model for as
  long; a chat turn asked meanwhile waits behind it.
- **Any local program can name a reader** in a heartbeat, as it can already claim to be the
  assistant: loopback is trusted. The picture would go to the port it named, on loopback only.
- **Windows and macOS: compiled, never run**, like the assistant itself there.

## Drafts of unsaved forms — limits (2026-10-14)

`ui/src/lib/drafts.ts`, `Resumed.svelte`; `decisions.md#ui`, 2026-10-14.

- **Per device, and not per notebook.** A draft is in the browser's or the phone app's own
  storage: not in a backup, not on another device, and shared by every notebook opened there.
- **One draft per new form**: a second new label replaces the first's draft once it is typed in.
  Something that exists being changed (a set, a routine, a packet's label, a logged entry) has
  a draft of its own, by its note, kept only while it differs from the note as it was opened.
- **A draft of a change does not know the note moved on.** Changed on another device meanwhile,
  the form still opens on the draft; *Start afresh* shows the note as it is now.
- **An ingredient's amount being changed inside a recipe is not drafted**: one number.
- **A label picture taken and never saved stays as an attachment** in the library.
- **Not seen on a phone**; tested in the suite with a stand-in for the device's storage. A
  browser set to clear its data on closing keeps nothing.
- **The amount step and a serving being chosen are not drafted**: one number each.

## Kept pictures and a label settled later — limits (2026-10-13)

`LogSheet.svelte` (`kept`, `saveChanged`, `fillIn`, `editLabel`); `decisions.md#data`, 2026-10-13.

- **Not seen on a phone**, and the phone half is the point: take, keep, save, back up. Driven in
  a headless browser against the real program; *Read it* fetched the kept original from the
  blob route and read it. On a phone that fetch goes through the shell's own protocol and has
  not been tried (the button is not shown there while the model is unfit).
- **Each picture is a few megabytes** and counts against the attachment limit a backup carries.
- **A kept picture cannot be taken out of a packet from Food**; edit the note's text.
- **Changing a label is not undoable as one step**, and renaming a packet is done on its note.
- **Filling in looks back 330 days**, in the food log's view only, and only entries in the
  food's own unit. An unread packet is logged in grams, since its unit is not known yet; if the
  label turns out per 100 ml those entries stay empty and the person is told.
- **A recipe's pictures are not shown in Food**, only in its note; the screen says one was kept.
- **A recipe started and abandoned stays**, with its name and nothing in it, until removed
  (*Remove this recipe*). That is the price of never losing one half-built (owner, 2026-10-14).
- **Nothing settles on its own.** A person opens the packet on the computer and presses *Read it*.

## A label from any country, and millilitres — limits (2026-10-13)

`ui/src/lib/food/label.ts`, `amount.ts`; `decisions.md#data`, 2026-10-13.

- **Not seen on a phone.** The form was looked at in a headless browser at 360 px.
- **An amount in millilitres cannot be a range** (least and most): the range keys and the
  core's `range_of` are in grams. The *Not sure of the amount?* line is simply not offered.
- **A label that gives a serving both ways** (*250 ml (258 g)*) is typed one way; the other is
  lost, and with it the only honest density the app could ever have had.
- **kJ turned into kcal is not the packet's own kcal** when it prints both (the form says so).
- **A looked-up product is always taken as per 100 g.** Open Food Facts keeps a drink's figures
  under the same names per 100 ml, and the look-up does not ask which; a drink found by its
  barcode is therefore filed in grams until the person changes the choice before saving.
- **`amount_ml` is new to everything that reads an amount.** The add sheet, the menu and the
  day's rows ask `amount.ts` or read `amount_<unit>`; the stand-in's range arithmetic and the
  core's still read grams only. A recipe built from a drink sums its values correctly and shows
  no total weight for it.
- **Per-serving figures are rounded on the way to per 100**, to the whole unit a value is kept
  in; logging one serving back can differ from the label by a unit.

## Reminders — where they stand (2026-10-13)

Built in 0.7.7 (`reminders.rs`, `ui/src/lib/reminders.svelte.ts`, `Reminders.kt` written by
`ci/android-inject-service.sh`). `decisions.md#ui`, 2026-10-13.

- **No Android alarms since 0.24.5.** `Reminders.kt`, its receivers and the boot permission are
  gone (`decisions.md#track-m`, 2026-10-31): they brought Play Protect's "harmful" verdict
  (*Play Protect calls the APK harmful*, below). On a phone a due reminder is a line in the open
  app; nothing arrives with the app closed.
- **On a computer the program rests for a waiting reminder** (`fm-serve/src/remind.rs`,
  `decisions.md` 2026-10-13, the second entry). Run for real on Linux with a stand-in
  `notify-send`: it rested, answered the assistant `503`, said two reminders and stopped.
  **Not run**: the Windows toast and the macOS `osascript` (written from documentation, and
  the Windows one compiles only on Windows — `cross` is the owner's to run); the assistant
  actually stopping its model on the `503` (the path is the tested app-has-gone one, but the
  two were not run together); a newer copy asking a resting one to leave.
- **Nothing starts at login.** After a restart of the computer nothing reminds until the app
  is opened once.
- **A resting program holds the port.** A different build started meanwhile asks it to leave;
  a copy from before 0.7.8 cannot rest, so there is nothing older to meet.
- **The only way to stop a resting program from the app is to turn reminders off.**
- **The 503 trusts the assistant's own header** from this machine: anything local sending
  `X-Formicaria-Agent: 1` to a resting program releases the assistant's slot, so a second
  assistant could be started on coming back while a first still ran. Only local software can.
- **Mail and calendar reading continue while it rests**: they run on the program's clock.
- **The open page keeps timers for twelve hours ahead**, re-asking every six.
- **Browser notifications need the page to be allowed**, and Chrome on Android refuses
  `new Notification` outside a service worker — there the line in the app is all there is
  (the phone app does not go this way; it uses the alarm).
- **A reminder's moment is worked out by the server on the app's clock** (2026-10-24, `at_ms`): the
  note's time read onto that clock from the vault's, so the same note reminds at the same moment on
  every device.
- **`remind` is a property typed by hand.** There is no field for it in the note's own panel.
- **A repeated note** (`weekdays`) is not reminded of: only `start` and `due`.
- **iOS**: the line in the app only, untested like everything else there.

## Importing a Logseq graph — what is still open (2026-10-15)

The fixes F1–F13 landed the same day; on the owner's 1,181-page graph every judged check of the
conformance harness passes (`logseq-import-plan-2026-10-14.md`). What remains:

- **Logseq whiteboards (`whiteboards/*.edn`, tldraw) and PDF highlight sidecars (`assets/*.edn`)
  are left behind**, counted in the preview. Excalidraw drawings do come over, as whiteboard notes.
- **A `{{query}}` is shown as code, not run**, and any macro this app has no meaning for likewise.
- **An import needs the disk space of what it brings** — attachments are always copied
  (`decisions.md#vault`, 2026-10-15). Leaving out by size or kind is the only way to spend less.
- **The scanners do not skip code and math** the way the rewrite does: a link written inside a code
  block is still *collected* (its file may be ingested), though it is never rewritten.
- **A search hit on a property shows the usual preview**, not where the word matched.
- **Measured on one real graph only** — Logseq, `:file/name-format :triple-lowbar`. An older
  `:legacy` name format or a non-default journal title format is handled in code but unmeasured.

## Play Protect calls the APK harmful (2026-10-30) — cleared in 0.24.5

Since about mid-October, installing or updating the phone app shows Google Play Protect's *"App scan
recommended"* and, after **Scan app**, *"Harmful app blocked — This app may be harmful. Installing
this app may put your device at risk."* — on every channel (in-app update, website, our F-Droid repo).
**More details → Install anyway** installs it; the phone maker's own scan finds nothing. The wording
matches none of Google's category strings (`developers.google.com/android/play-protect/warning-strings`),
so Google names no reason.

- **Suspected:** the permission profile — microphone + update installer + start at boot + wake-up
  alarms. It appeared after 0.7.7 added the boot receiver. Evidence and the first fix:
  `decisions.md` 2026-10-30, *the restart receiver is on only while a reminder waits*.
- **The test is a release.** Each fix ships, the owner updates and taps **Scan app**, and the result
  goes here. Many small apps saw one-off flags clear by themselves in the next build (Molly,
  Haven), so one clean scan is a good sign, not proof; a flag that stays across releases is the
  pattern.
- **Results:**
  - 0.24.2 (restart receiver off unless a reminder waits) — **still harmful** (2026-10-31, updated
    through F-Droid). The APK was checked: the receiver ships switched off, so the fix shipped as meant.
  - 0.24.4 (no `REQUEST_INSTALL_PACKAGES`; Update opens the APK in the browser —
    `decisions.md#track-m`, 2026-10-31) — **still harmful** (2026-10-31, updated through F-Droid).
    The published APK was checked: no `REQUEST_INSTALL_PACKAGES`, same signer. 0.24.3 carried the
    change but has no APK: its runner ran out of disk (`android.yml` now clears room first).
  - So neither start-at-boot alone nor the installer is the trigger, or the verdict no longer
    depends on the APK at all (a reputation held against the package or the signing key).
  - 0.24.5 (reminders gone from Android: no `RECEIVE_BOOT_COMPLETED`, no boot or alarm receivers,
    no `AlarmManager`, no page-written notifications — `decisions.md#track-m`, 2026-10-31) —
    **no warning** (2026-10-31, updated through F-Droid). The published APK was checked: version
    code 24005, none of those entries, same signer as 0.24.4.
- **So the trigger was the reminders' Android side** (start at boot + exported receivers + wake-up
  alarms + page-written notifications), not the installer, and not a reputation held against the
  package or key. Disabling the boot receiver (0.24.2) was not enough: the declarations alone
  counted.
- **Watch for a return.** One clean scan is a good sign, not proof (see above). Adding back any of
  `RECEIVE_BOOT_COMPLETED`, a manifest `<receiver>`, `AlarmManager`, installing apps or a bridge
  that posts notifications is the likely way to bring the verdict back: `ci/checks.sh` refuses them
  in `ci/android-inject-service.sh`, and `decisions.md#track-m` (2026-10-31, *Play Protect's verdict
  cleared in 0.24.5*) holds the rule. If the verdict
  returns anyway, the next suspects are the two executables bundled as `lib*.so` and run from
  `nativeLibraryDir` (`libllama-server.so`, `libwhisper-server.so`), then the microphone with the
  foreground service.

## Food search, drinks and the values on Day — limits (2026-10-31)

Built from `food-values-plan-2026-10-30.md`; `decisions.md#data`, 2026-10-31; the measurement is
`food-search-ranks-2026-10-31.md`.

- **The plain food first is measured on 66 words, not proven.** 47 come first (22 before), 61 in
  the first five (48). *café*, *caffè* and *beurre* moved one place down, among kinds of coffee
  and butter that tie on every rule. The rules know the four languages' words for raw, plain and
  average (`AS_IT_COMES`); a table naming a plain food some other way gets no lift.
- **A word inside a longer German word is not found** (*wasser* in *Trinkwasser*, *ei* in
  *Hühnerei*): the index matches the start of a word. Not an ordering question.
- **The person's own foods first are matched by the title**, each word typed beginning a word of
  it. A food logged under a name the person typed (Quick add) is found by that name only. At most
  three are shown; not while choosing a recipe's ingredient.
- **No millilitres for a food from the list.** A drink is logged in grams. The honest bridge is
  the Swiss table's density for 126 foods, not carried yet (*The food list with the Swiss table*
  above). A packet's label in ml is unaffected.
- **Water has no glass.** No table gives drinking water a portion, and formicaria makes none up.
  Portions borrowed from the same food in another table reach 488 foods (CREA's Italian standard
  portion first, then USDA's); a food in no group gets none.
- **Caffeine and alcohol are only as complete as the list.** Many drinks carry them; a coffee typed
  by hand without its caffeine counts as none, and the sheet says *from n of m entries*.
- **Pinned values live in the profile note** (`day_values`), three at most, as rings on Day (later
  the same day). A vault's own copy of the Day view still has its details replaced by the pins;
  the Trends view's body-log values (weight, steps) stay. A person with more than three pinned
  before sees the first three. **Water's ring has no figure until the sex is set** in *About you*:
  EFSA's differs by it, and none is guessed.
- **A food on Day is one press further**: its meal is folded until pressed (or until something is
  added to it on the day on screen).
- **Supplements** (later the same day): a label per piece, counted in pieces. **The upper levels
  that apply only to supplements** (magnesium, folic acid, preformed vitamin A) are still not on the
  sheet, though a supplement's entry could now say its form. **No omega-3, biotin, chromium**: the
  app has no key for them, so a label's line for one cannot be kept. A piece's weight is never
  assumed, so a *shopping list* adds pieces apart and shows *2 ×* where the piece is unnamed. Seen
  at phone width in a browser, not on a phone.
- **Nothing here has been seen on a phone.**

## Search — what it cannot find (2026-10-29)

Measured with the app's own tokenizer on SQLite 3.46.1; the full survey and the plan are in Myrme's
`docs/research/2026-10-29-search-and-retrieval.md` (in a sibling checkout). **Fixed the same day**
(`decisions.md#seams`, *search ranks by relevance and finds words inside words*): results are ranked,
Chinese words and the inside of compound words are found. What remains:

- **Foods cannot be searched by nutrient.** The food pack's search is over names only; the amounts
  are stored but nothing asks "which foods are rich in vitamin K".
- **Inside a word, `LIKE` folds only ASCII case and no accents.** `beratung` finds
  *Ernährungsberatung*; a term spelled without its accent is still found where it **starts** a word
  (the index folds those), but not inside one (`ahrung` misses *Ernährung*). Non-ASCII capitals
  inside a word (`ÄRZTE` for `ärzte`) are not folded either.
- **The inside-a-word search is a scan**: ~13 ms over 20 MB of note text in a debug build
  (`perf.rs`), ~30 ms over 47 MB in a script. A vault with very large extracted PDFs pays more per
  keystroke; a phone has not been measured.
- **No synonyms, typo tolerance or meaning** — `vitamin K` does not find *phylloquinone*. Plan: the
  research doc's S2–S5.
- **A long first line is not a title** (2026-12-01, `decisions.md#seams`): an untitled note is ranked
  by its first line only when it is at most 80 characters; a note named by a longer line ranks as a
  body mention.

## Nutrient values — what is still missing (2026-10-29)

The audit and the six fixes (`foods@2026.10.4`): `nutrient-data-audit-2026-10-29.md`, `decisions.md#data`.
What remains after them: **borrowing is conservative** — choline reaches 16–28% of each European
table's foods, CREA's vitamins about 30%; a food with no confident USDA match keeps its table's gap,
and the nutrients sheet says which table never measures it. **CREA has no iodine** and neither has
USDA. **A borrowed value is an estimate from another food**, named beside it; borderline matches exist
(listed in the audit). **Old entries are not recomputed** (their B12 and D in µg are read ×1000).

## Deferred (intentionally not built yet)

- Global capture hotkey (was window-only; needs rethinking for the browser).
- Optional mlua scripting hatch.
- **v2:** watched inbox, video posters, semantic search, OCR of images for search (Myrme's OCR
  reads printed pages for `/transcribe` only). (Shipped since this list was written: the CodeMirror
  editor that renders as you write, v0.6.9; the *Linked from* backlinks panel, 2026-07-21, derived by
  scanning — no link index.)
- **Whiteboard PDF export and the `Source`/local-model ingest module** are *planned, with the design
  decided* — see [plan.md](./plan.md) (Track S). (Calendars, read-only, shipped 2026-10-09; the
  whiteboard-in-a-note shipped.)

## Historical / no longer relevant

- The entire "desktop window rendering / blank WebKitGTK / gui-env / global
  shortcut / custom-protocol / screenshot recipe" saga is **dead** — the window
  was removed 2026-07-15. Ignore those notes for how-to-run; kept only as the
  reason behind the browser pivot ([decisions.md](./decisions.md)).

## Traps for whoever works here next

- **"It passes locally" was the input, not the output — and `sh ci/like-a-runner.sh` is the
  answer.** When `ci.yml` was finally dispatched on 2026-09-10 after eight weeks, it failed **eight
  times for eight different reasons**, every one a check that passed only because of something the
  developer's machine already had: a global `git config user.name`; a leftover
  `target/debug/deps/fm` hiding a race in the fixture that copies it; a fast CPU under a 100 ms
  budget that needs 113 ms on a 4-core runner; a `/usr/include` that agrees with conda's compiler
  where the runner's does not; a warm `rust-cache` that meant `libgit2-sys` was never compiled at
  all; a single timing sample read as signal when it was scheduling noise; and a locale, where
  `en_US.UTF-8` sorts `windows_aarch64` before `windows-link` and C collation does not. **Not one
  was a regression** — all were written after the last remote run.

  The script reproduces what a runner does not have. **Blind precisely**: its own first version
  pointed `HOME` at an empty directory and broke `pnpm`, inventing a failure a runner would never
  see — the same mistake as blinding `git(1)` without `libgit2`, which produces a false failure in
  `git_differential`. It now links `.local` and `.cache` through and withholds only the git
  configuration.

- **A warm cache hid a broken build for two months.** `libz-sys` probes for a *system* zlib and
  exports where it found it as `DEP_Z_INCLUDE`; `libgit2-sys`'s build script turns that straight
  into an `-I` (its `build.rs:294`). On a GitHub runner that is `/usr/include`, so Ubuntu's glibc
  headers reach a compile driven by **conda's gcc**, whose sysroot carries an older glibc — and the
  errors appear *inside the system headers*, which reads like a broken machine rather than a
  configuration mistake:

      /usr/include/stdlib.h:725:35: error: expected ',' or ';' before '__attribute_alloc_align__'
      /usr/include/stdint.h:41:10: fatal error: bits/stdint-least.h: No such file or directory

  **Four CI runs in a row restored `libgit2-sys` from `rust-cache` and never compiled it.** The
  fifth ran while GitHub's cache service was answering 400s, rebuilt from scratch, and failed. It
  does not reproduce on a developer machine, whose `/usr/include` agrees with conda's compiler.
  Fixed 2026-09-10 with `LIBZ_SYS_STATIC = "1"` in the default activation env, so zlib is built
  in-tree like `vendored-libgit2` and `vendored-openssl` beside it, and no system include directory
  can reach the compile. Left at `"0"` for the Android environment, which cross-compiles against
  the NDK's zlib and works.

  **The general lesson: a cache can hide a build failure indefinitely, and the first cold run after
  an image or toolchain change is where it surfaces.** If a CI build breaks for no reason you
  changed, check whether that run rebuilt something the previous ones restored.

- **The merge-driver fixture raced against itself, and a leftover file hid it for eight weeks.**
  Three `fm-cli` suites copy the built `fm` beside their test binary so `install_merge_driver` can
  resolve `current_exe().parent()/fm`; without it the driver is *cleared* and every "desktop"
  assertion silently measures bare git, which conflicts on the `updated:` line of any two-sided
  edit. The copy went to `fm.{process::id()}.tmp` — **constant within a process**, while the tests
  in a binary are threads — so they raced on one path: `Text file busy` when one execs it as another
  writes, `No such file or directory` when one renames it out from under another. Every error was
  `let _ = …`, so the losers carried on driverless.

  **It passed on every developer machine because a *stamped leftover* `deps/fm` from an earlier run
  made all threads return early**, so no copy was attempted and no race occurred. A fresh runner has
  no leftover, all threads try at once, and exactly the tests that ran before the winning `rename`
  fail — deterministically, twice out of four, identically on repeat.

  Fixed 2026-09-10: a `std::sync::Once` (so late threads *wait* rather than race), a temp name
  unique per process **and** thread (two test binaries share `deps/`), and every step checked
  instead of discarded. **Reproduce a fresh machine by deleting the leftover**, not by trusting a
  green local run:

      rm -f target/debug/deps/fm target/debug/deps/fm.stamp && pixi run ci

- **Three tests passed only because the developer had run `git config --global user.name` once.**
  `set_remote` refuses without an identity — deliberately, because from that point every commit
  carries a name into somebody else's clone. `identity()` reads `git config user.name` **in the
  vault**, and `git config` falls through to the *global* file, so a fixture that never set one
  silently inherited the developer's. On a fresh clone or a runner there is none, and `pixi run ci`
  — the gate `CONTRIBUTING.md` tells every contributor to run — failed on tests that have nothing
  to do with identity. Found 2026-09-10, the first time `ci.yml` had been dispatched in weeks.
  Fixed by giving each fixture its own identity.

  **How to check for more of these:** run the gate with the global config hidden. And hide it from
  **both** git implementations — `GIT_CONFIG_GLOBAL=/dev/null` is a git(1) feature that **libgit2
  ignores**, so blinding only git(1) makes the two backends disagree about the world and produces a
  *false* failure in `git_differential::ensure_repo_leaves_both_vaults_in_the_same_state` (which is
  correct, and was nearly "fixed" on the strength of it). `HOME` must move too:

      pixi run -- env HOME=$(mktemp -d) GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null \
        cargo test --workspace --features native-git

- **The release notes were thrown away for five releases, and reading them back locally worked
  perfectly.** `release.yml` takes the release message from the annotated tag
  (`git tag -l --format='%(contents)'`) — documented, deliberate, *"impossible to forget, because
  writing it is part of cutting the tag"*. But `actions/checkout` fetches
  `+<commit-sha>:refs/tags/<tag>` — **the commit, not the tag** — so the runner's tag is
  **lightweight**, and `%(contents)` on a lightweight tag returns the *commit's* message.
  v0.3.0 through v0.5.1 each published their `chore(release):` commit, `Co-Authored-By` trailers
  and all, where the notes should have been. `fetch-depth: 0` does not help: it deepens history, it
  does not turn a lightweight tag into an annotated one.

  **Why nobody noticed.** The mechanism was documented, the annotation really was written every
  time, and `git tag -l --format='%(contents)' vX.Y.Z` on a laptop prints it correctly — the bug
  exists only on the runner, and the published page was never read back. Fixed 2026-09-10 by
  fetching the tag object explicitly and refusing to use a lightweight tag's contents at all
  (it now degrades to *no* notes, which is visibly wrong, rather than to a developer commit
  message, which looks deliberate). `ci/checks.sh` guards both halves. The four affected release
  pages were repaired by hand from the annotations, which were still sitting in the tags.

  **The general lesson: verifying the input is not verifying the output.** Every check here was on
  the tag, and the tag was always right.

- **`git tag -a -F` eats the release message's headings**, and the release publishes without them.
  The message lives in the annotated tag (`release.yml:303-310` reads it back with
  `%(contents)`), and the house format opens `### What's new in X.Y.Z`. `-F` defaults to
  `--cleanup=strip`, which discards every line starting with `#` — so all three `###` headings
  vanished from the v0.5.0 tag, silently, exit 0. **Use `--cleanup=verbatim`.** Caught 2026-09-09
  only because the tag was read back before being pushed; pushing is what publishes, so there is no
  second chance. Verify with `git tag -l --format='%(contents)' vX.Y.Z | grep -c '^### '` — that
  reads it exactly as the workflow will.

- **A test fixture cached by *existence* expires silently, and the test keeps passing.** Three
  `fm-cli` suites copy the built `fm` beside the test binary so `git::ensure_repo` can find the merge
  driver — without it `install_merge_driver` *clears* the driver and the "desktop" half of every
  two-device test measures **bare git**, not our code. The copy was `if !dst.exists()`, so whatever a
  previous run left in `target/debug/deps/fm` answered for ever: found 2026-09-07 to be **six weeks
  old**. Nothing failed. `a_clean_merge_is_byte_identical_on_both_devices` even carried a doc comment
  explaining that a `merge_texts` mutation leaving it green was *correct rather than a gap* — and
  once the fixture was fresh, that mutation failed it, and so did a real cross-device divergence
  (`decisions.md`, 2026-09-07). Anywhere a test writes a fixture into `target/`, ask what happens on
  the thousandth run rather than the first.

  **And "stale" cannot be decided by mtime here, which is the second half of the same trap.**
  `pixi run ci` runs `test` (no `native-git`) and `test-native-git` as separate tasks, so cargo
  alternates two different `fm` builds through `target/debug/fm` — and restoring a *cached* artifact
  moves its mtime **backwards**. Measured the same day: a 102 MB native build stamped 18:59 sitting
  beside the 57 MB plain one stamped 18:57, in that order. An "older than the source" test therefore
  reports fresh for ever. The fix is a **stamp** of (length, mtime) compared for *equality*, plus
  executing the new copy before renaming it into place — the two tasks can also be mid-swap on the
  source while a test reads it, and a truncated driver is the quietest failure in the tree: git takes
  the failed exec as "conflict" and hands back `%A` untouched, so the merge yields one side, no
  markers, and no error anywhere.

- **`pixi run ci` still flakes under load, and raising the timeout again is not the answer.**
  Observed 2026-09-07: a full gate run failed with two UI tests timing out at 20 s
  (`ingest.phone.test.ts`'s oversized-file case and `App.features.test.ts`'s editor open), and the
  run reported **280 s of test time against ~100 s** for the green runs either side of it. Both
  files passed alone; `pixi run test-ui` passed clean; the next full gate passed. So it is
  contention, not logic.

  **The project has already been round this loop.** `ui/vitest.config.ts` records the first pass:
  both budgets sat at 5000, a `findBy*` that needed to retry consumed the whole test budget, and
  the failure read `Test timed out in 5000ms` at the `it(...)` line with no element name and no
  DOM. That was fixed by ordering the two budgets and raising `testTimeout` to 20 s. **It has now
  been exceeded too**, which says the budget was never the variable — machine load is, and there
  is no number that outruns it.
  What would actually help is bounding the concurrency (vitest's `poolOptions`/`maxWorkers`) so a
  gate run costs wall-clock instead of a coin toss, or splitting the two `App.*` suites that mount
  the whole app. **Do not simply raise 20 s to 40 s**: that is the treadmill this entry exists to
  stop, and a gate that fails on a train is a gate people learn to ignore (`fetch.rs`).

- **The app has no URL routing, so a screenshot tool cannot ask for a view.** Which view is open
  lives in `localStorage`, and the app correctly sets `frame-ancestors 'none'` — so
  `chromium --screenshot` reaches the default view and nothing else, and the obvious iframe trick is
  closed. That is why `ci/shots.py` is a ~150-line CDP driver rather than a one-line invocation. Its
  own trap, which ate three attempts: **`--virtual-time-budget` does not survive a redirect.**

- **A hand-written mock can contradict itself, and `tsc` will not say a word.** `ui/src/lib/mock.ts`
  answers ninety-odd arms through a bare `as T`, so two arms may report different values for one
  fact and still typecheck. It happened: the `config` arm hardcoded `repo: null` and
  `restic_password_set: false` while `set_restic_repo`/`set_restic_password` wrote the mock's state
  and `backup_status` read it — you could save a repository in the backup panel under `pnpm dev`
  and watch Settings go on reporting none. **A type annotation would not have caught it**: both
  shapes are `string | null`, so `satisfies Config` is satisfied by the wrong answer. What catches
  it is asserting two arms answer the same question the same way after a write
  (`mock.contract.test.ts`). Fixed 2026-09-07; the shape is what to watch for, not the instance.

- **A count in a comment is a claim, and it rots silently.** `dispatch.rs` said *"five arms exist
  precisely to drop the lock before doing slow I/O"* and named them. It was true when written. Then
  `activity` turned out to be a sixth that did **not** drop it — and the comment's confident count
  is part of why nobody looked, because a list that names five reads as exhaustive. `ingest_unlocked`
  later became a seventh, and by 2026-09-05 the same sentence had been copied verbatim into two
  test files, so the wrong number was asserted in prose in three places and matched by none of them.
  The same shape bit `ci/checks.sh`, whose header claimed *"97 tests skip … 72 on git, 7 on restic"*
  when the real figures were 143 and 9 on the day it was written — and 72 + 7 is not 97.
  **Describe the discipline, not the tally.** If a number is genuinely load-bearing, make CI count
  it: `commands.md`'s arm count is checked against `dispatch.rs` for exactly this reason, after
  saying 81 for as long as there were 85.

- **A test that does not touch a process-global still races on it.** `fm-core/tests/backup.rs` had
  one test setting `RESTIC_CACHE_DIR` to a `TempDir` and four that set nothing — which was fine,
  because with a single setter there was no race and the other four quietly used the real
  `~/.cache/restic`. Adding a *second* setter on 2026-09-04 broke **the four that had not
  changed**: they inherited a path whose `TempDir` had already been dropped, and restic failed on
  a cache directory that no longer existed. The failures moved between runs, which reads like four
  unrelated flaky tests rather than one shared variable.
  **Every restic test now takes `restic_cache()`**, which holds a mutex and hands back its own
  directory. The cost is stated in its doc comment: the file serialises, ~11 s → ~34 s. Same shape
  as `secrets.rs`'s `ENV` lock and `backup_records_everything.rs`'s `FM_VAULTS` one — this is the
  third instance, so treat *"a process-global in a test"* as needing a lock by default.


- **`adb shell` re-parses your command on the device, and a guard written without a negative
  control cannot tell you.** `ci/android-smoke.sh` was run for the first time on 2026-09-04 and
  failed at the seed step. Two bugs, stacked, and the second hid the first:
  1. It looked for the vault at `files/vaults/notes/notes`. There is no `files/`: Tauri's
     `app_data_dir()` on Android **is** `/data/data/<pkg>`, and `configure_paths`
     (`mobile/src-tauri/src/lib.rs`) puts the root at `<that>/vaults`. `run-as` lands there too.
  2. The test was `adb shell run-as $PKG sh -c "[ -d $dir ]"`. `adb shell` **joins its arguments
     and hands the string to the device's shell, which re-parses it** — so the brackets arrive as
     separate words and it dies with `[: missing ]`, **exit 2, for every path including a correct
     one**. The seeding write had the same disease one layer worse: `>` was applied by the *outer*
     shell, whose working directory is `/` and not the sandbox, so it wrote nothing and could not
     have. The fix is to quote the whole command as one string:
     `adb shell "run-as $PKG sh -c 'printf ... > path'"`.

  So the wrong path in (1) was undiagnosable from the failure message, because (2) guaranteed the
  same message either way. **Verify a device-side guard in both directions** — `test -d` on a
  directory that exists *and* on one that does not — before believing it. `android-smoke` now
  passes: four launches, all painted, deviation ~25.8 against a threshold of 10.


- **A test can pass because of the machine's ambient git configuration, and the maintainer's
  machine is the one least able to notice.** `acquire.rs` asserted *"a typo is not an auth
  problem"* — that `probe_remote` on a nonexistent GitHub URL returns `unreachable`, not
  `needs_auth`. It passed here for seven weeks and fails on a fresh machine, because **GitHub
  answers an anonymous `git-upload-pack` request with `401 WWW-Authenticate: Basic` for a private
  repository and for one that was never created, identically** — deliberately, so a 404 cannot be
  used to enumerate private repos (measured 2026-09-04 against both). With a credential helper git
  authenticates, gets a real 404, and the typo is named correctly. **With no helper the two cases
  are genuinely indistinguishable**, and `needs_auth` is the honest answer. So the assertion is a
  claim about the *machine*, not about the code. It is now conditioned on
  `fm_core::git::credential_helper().is_some()` and skips with a reason otherwise.
  **The general form: run the suite once with `GIT_CONFIG_GLOBAL=/dev/null
  GIT_CONFIG_SYSTEM=/dev/null GIT_TERMINAL_PROMPT=0` before believing anything it says about a
  remote.** The same run caught a second one — the online clone test had been pointed at this
  project's own (then private) repository and was passing through the maintainer's credential
  helper, so it was not testing an anonymous clone at all. It uses `octocat/Hello-World` now,
  overridable with `FM_TEST_PUBLIC_REPO`.


- **`ci/ios-smoke.sh` was written blind, and rung 3 has still never been dispatched.** Rungs 2 and
  4 *have* run (2026-09-03: built, installed, launched, painted — `decisions.md` carries the job
  number), so this entry's original *"never executed anywhere"* no longer holds; what does hold is
  everything below about why a first run of any new rung is a coin toss, and rung 3 — the one that
  would prove the editor, the whiteboard and `fmblob:` — is that first run. It was
  written on Linux against the pinned tauri-cli v2.11.4 source, not against a run: there is no Mac
  here, and `mobile/src-tauri` cannot even be `cargo check`ed on this machine (a Linux check dies in
  `libdbus-sys`, and an iOS target needs Xcode for the vendored C). `sh -n`, a read-through, and the
  Darwin refusal path are the whole of the local verification — except the parsers, which **are**
  covered: `sh ci/ios-smoke.sh --self-test` runs the three `simctl` text filters against captured
  fixtures, needs no Mac or network, and `ci/checks.sh` runs it on every commit. So: **expect the first `rung2` dispatch to fail on something
  mechanical** — a `simctl` format, a path — and read that as the script being new, not as iOS being
  closed. An adversarial review already found four such defects before the first dispatch, including
  a blank-screen check that would have *passed* on the home screen. The kill criterion is about the
  *app* (blank screen **and** an empty pty), not about the harness. Everything the script needs is
  discovered at runtime rather than hardcoded, precisely because of this.
- **`std::env::set_var` in a test is process-global, and cargo runs a binary's tests in parallel.**
  `pixi run ci` — the single gate — failed roughly **1 run in 8** for as long as
  `crates/fm-core/tests/git_transport.rs` had two tests. One sets `GIT_CONFIG_COUNT`/`KEY_0`/
  `VALUE_0` to simulate a permissive `~/.gitconfig` and removes them afterwards; the sibling's
  `git init` would land in the window where the count and key were still set and the value was
  gone, and git refuses that outright (`missing config value GIT_CONFIG_VALUE_0`). It reads like a
  git or environment bug and is neither. **Measured 2026-09-03: 1/8 failures parallel, 0/4 with
  `--test-threads=1`, 0/20 after the fix.**
  **The instructive part is how it got there.** The file's header already carried the invariant —
  *"One test, not several: it manipulates process-wide environment, so it must not race a sibling"*
  — and a second test was added anyway. A comment cannot stop that; a `static ENV_LOCK: Mutex<()>`
  both tests take can, and now does (poison-recovering, so a failed assertion reports itself rather
  than cascading). **Any future test in that file must take the lock**, and any *other* test binary
  that touches the environment needs its own.
- **A rust-cache can report `full match: true` and save you nothing — check *which* directory it
  hit.** Measured from run **91415007453** (rung 3, cancelled at ~17 min), and this table is the
  antidote to guessing at CI cost, which was done twice here before anyone read a log:

  | Step | Time |
  |---|---|
  | `setup-pixi` (**cache miss**) | 59s |
  | `rust-cache` restore — **full hit**, 2s to restore | 6s |
  | the frontend (three `pnpm install`s) | **15s** |
  | `boot it, twice` — of which: init+brew 26s, **build 464s**, sim boot 86s, install 87s, two launches 38s | **786s** |
  | upload-artifact + job teardown | 161s |

  **The build is 60% of the job and it was uncached.** `mobile/src-tauri/Cargo.toml:6` — *"Outside
  the workspace on purpose"* — so the iOS app compiles into `mobile/src-tauri/target`, while
  `Swatinem/rust-cache` was told only `workspaces: . -> target`. It hit perfectly on a directory the
  iOS build scarcely touches, and vendored OpenSSL, libgit2 and SQLite were rebuilt for the
  simulator triple every dispatch. Fixed by listing both workspaces in rungs 2 and 5 (rungs 1 and 4
  do not build the mobile crate). **Watch the cache size**: that target dir is multi-GB, GitHub
  evicts LRU past 10 GB per repo, and an evicted cache is indistinguishable from no cache.

  **The corrections this forced**, recorded because both were asserted here before being measured:
  the pixi pin below is worth about **50 seconds**, not minutes; and the missing pnpm store cache
  was worth about **15 seconds**, not the "minutes per run" it was called when it was found. Both
  fixes are right and both were oversold. **Read the per-step timings before naming a cost driver.**
- **Every pixi cache miss since this repo had CI was one unpinned input.** Reported by the owner as
  *"I always see pixi cache misses"* (2026-09-03) — correctly, and after it had been waved off once.
  `setup-pixi@v0.8.1` (`src/cache.ts`) keys on
  `sha256( sha256(pixi.lock) + sha256(environments) + sha256(the pixi binary) + path + cwd )`
  and calls `restoreCache(paths, key, undefined, …)` — **the third argument is `restoreKeys`, so
  there is no prefix fallback**: exact match, or a full miss and a full reinstall. `pixi-version`
  was unset in all eight blocks, so the action fetched **latest**, and every pixi release (roughly
  fortnightly) rotated the key for **every workflow at once**. Manually-dispatched workflows fare
  worst: the gap between two `ios.yml` dispatches exceeds the gap between two pixi releases, so they
  essentially never hit. Now pinned to `v0.72.2` everywhere and CI-guarded (one version repo-wide;
  every block pinned). **Raising it is a deliberate, all-blocks-together edit that costs one cold
  install per workflow** — that is the price of the pin, and it is worth paying.
  Two related facts worth keeping in the same place, because they make misses look mysterious:
  a **cancelled** job saves no cache at all (the post-step never runs), and `Swatinem/rust-cache`
  defaults `cache-on-failure` to **false**, which is why the iOS jobs set it explicitly.
- **A simulator that cannot boot is indistinguishable from one that is slow, and `simctl` will wait
  forever.** The first `rung=3` dispatch (2026-09-03) was **cancelled by the owner past 20 minutes**
  with no end in sight, against a measured band of 2.8–7.7 min. It was not the cache and not the
  build — the log shows `formicaria.app` built and both launches painted. The sweep resolved
  `FM_IOS_SIZES` against **`simctl list devicetypes`**, which is what Xcode *knows about*: Xcode 26
  still lists `iPhone-SE-3rd-generation`, so `simctl create` succeeded, no installed iOS 26 runtime
  would pair with it, and `bootstatus -b` — **which has no timeout** — sat. The guard above it only
  ever handled *"no such device type"*. Then the second size created and cold-booted another fresh
  device, so the cost compounded.
  **Fixed three ways, all in `ci/lib/simctl.sh`:** sizes now resolve against `simctl list devices
  available` (the list that has already paired device *and* runtime, so a match boots and a miss is
  an instant skip); the runner's own pre-created devices are reused, removing a create and a cold
  boot per size; and **every** boot goes through `boot_with_deadline` — including the primary one,
  which was equally unbounded. `pick_device_by` is self-tested against the real device list from
  that job, including the case that bit: `iPhone-SE` must come back **empty**, not as some other
  device. **The generalisation worth keeping:** on a billed runner, every wait needs an upper bound,
  and so does the give-up path — `simctl shutdown` has no timeout either, so it is fired and
  forgotten rather than waited on.
- **`＋ Media` would have crashed the app on iOS, and nothing would have said why.** Found by audit
  on 2026-09-03, before anyone was asked to install anything. On iOS a missing `NS*UsageDescription`
  is **not a denied permission — the system terminates the app** the moment the API is touched, and
  `NotePanel.svelte` renders `＋ Media` on every note being edited with **no platform gate**: Record
  audio reaches `getUserMedia`, Take a photo and Record a video reach the camera, and the file items
  reach the photo library. Four keys, none declared. Two taps from a tester, and it would have read
  as "your app is broken" — correctly. `ci/ios-inject-plist.sh` injects them; `ci/checks.sh` guards
  the injection on Linux; `ci/ios-package.sh` asserts they survived into the built `.ipa`.
  **The wording of each is user-visible** — it is what the system prompt shows — so it says what is
  accessed and when, rather than being a string that merely satisfies the linker.
- **The iOS `.ipa` is the first artifact here meant for users that has never run on its target.**
  `ci/ios-package.sh` (rung 5) is written blind against tauri-cli v2.11.4's source, exactly as
  `ci/ios-smoke.sh` was, and expects the same first-dispatch mechanical failures. Its parsers are
  self-tested (`--self-test`, run by `ci/checks.sh`); nothing else in it is. **What no job here can
  ever answer:** whether the `.ipa` re-signs under a free Apple ID, installs, launches, or syncs on
  a physical iPhone. Do not let "rung 5 is green" become "iOS works" — it means the file is the
  right shape. Three consequences follow, and none of them is fixed:
  - **G5 — container-relative vault paths. Fixed 2026-09-03, hardware-unverified.** A managed
    vault persists as `@root/<name>` and resolves against the current root at read time, and a
    stale absolute container path is healed on read for anyone on a pre-marker build
    (`decisions.md`, *a managed vault persists as `@root/<name>`*). **Still unverified on hardware
    like everything else here** — the tests prove the resolution, not that iOS moves a container
    the way this assumes.
  - **LAN pairing — key added 2026-09-03, and the entry it replaced was partly wrong.** It claimed `NSBonjourServices` was needed too. Reading the code says
    otherwise: `fm-serve/src/share.rs:357-370` advertises `<hostname>.local` and the phone
    **resolves** that name. `NSBonjourServices` is required for *browsing* services
    (`NWBrowser`/`NSNetServiceBrowser`), which nothing here does — and inventing a service type to
    satisfy a key we do not need is the exact class of guess this project keeps paying for.
    `NSLocalNetworkUsageDescription` is injected by `ci/ios-inject-plist.sh`. **Still unverified on
    hardware**: a Simulator does not enforce the permission, so no rung can prove the prompt appears
    or that resolution works behind it. git-over-HTTPS sync is unaffected (rung 4 proved it).
  - **The app must never acquire a free-team-forbidden entitlement** — App Groups, keychain
    sharing, push, iCloud, associated domains, Sign in with Apple, Apple Pay. Ticking a capability
    box writes one, and it would make the artifact unsignable by every user it exists for.
    `ci/ios-package.sh` asserts their absence; that assertion is the only guard.
- **`ci/ios-logs.sh` has never completed a real fetch** — only its refusal paths are exercised (no
  credentials, and a bad token: both exit 1 with a usable message and leave no directory behind). It
  is *not* billed and needs no Mac; it needs `gh` logged in or a `GH_TOKEN`/`GITHUB_TOKEN` with
  `actions:read`, neither of which exists in an agent session here. If it misbehaves, downloading the
  run's zip from the Actions page by hand is the fallback and costs nothing.

- **A component test cannot tell you a thing is visible, and neither can grepping the bundle.**
  Demonstrated expensively on 2026-08-30: the panel's view rail shipped `display: none` at every
  width and survived two commits. It had `display: flex` inside `@media (min-width: 60rem)` and
  `display: none` in a base rule *later* in the file — **a media query adds no specificity**, so the
  two tied and source order decided. The component test found the `<nav>` and its buttons and passed
  throughout, because **jsdom applies no CSS**; the "verification" then grepped the built bundle for
  the class name, which proves the markup ships and says nothing about whether it renders.
  **There is no headless browser wired into this project**, so anything whose failure mode is
  *invisible* — a layout, a collapsed state, a media query — is eyes-on-a-browser or it is unverified.
  Say "not verified" rather than describing a string match as one. `ci/checks.sh` now fails on a bare
  `display: none` for `.panel-views` specifically; the general hazard has no guard.

- **"Is the app I am looking at the app I just built?" — two ways it is not, and neither looks like
  it.** Cost an hour on 2026-08-30.
  1. **A release binary serves the UI compiled into it.** `FM_UI_DIST` is the dev loop only
     (`main.rs:103`); every release launch serves `UI_ASSETS`. So **`pnpm -C ui build` alone can
     never change what a release binary shows** — only `pixi run build`, and the order matters
     because the embed reads `ui/dist` at compile time. The misleading part is that the process
     start time is *later* than the `ui/dist` build, which makes it look current.
  2. **Relaunching within ~90 s of closing the tab used to hand you back the previous binary.** The
     server keeps the port for up to 90 s after its last tab goes (the watchdog's allowance for a
     throttled beat), and the `AddrInUse` arm handed the browser to whatever was already there.
     Fixed 2026-08-30: `/api/alive` reports the running server's build and a different one is
     refused with instructions rather than silently served.
  **The honest check**, which a timestamp cannot give you: fetch the served asset and grep it for a
  string only the new build contains — `curl -s localhost:8765/` for the hashed `index-*.js` name,
  then `curl` that and look for e.g. `timelineMode` or `kind=thumb`. A timestamp says when a file
  was written; a string says what is inside it.

- **`tauri icon` is nondeterministic for `.icns` only** — still true, no longer a hazard. The
  release script regenerates every icon from `icon-source.svg`, and that one file comes back the
  same 44312 bytes with ~43k of them reordered while every other generated icon is byte-identical
  (measured 2026-08-30, re-measured across four builds 2026-09-09). **Since 2026-09-09
  `ci/android-release.sh` restores it immediately after generating**, so a release build leaves the
  tree clean and there is nothing to sweep up.

  **Why it needed the script and not the warning.** This entry used to end *"do not sweep it into a
  commit with `git add -A` without looking, which is exactly how it got into `9a48a1f`"* — and it
  then got into `94442c5` and `4a3d3dc` the same way, one of them while the script's own header was
  being edited to describe the problem. Three times, against a warning that was already written and
  already correct. Worth keeping as the example: a hazard a person must remember at exactly the
  wrong moment is not mitigated by documenting it.

  Only `icon.icns` is restored. Restoring the whole directory would silently revert a real edit to
  `icon-source.svg`. Whether these should be generated at build time rather than tracked is still
  open.

- **The visual pass is part-done, and these are the parts that are not.** Shipped 2026-08-30:
  hue-derived status colour, `EmptyState` wired into all six renderers that had hand-rolled text
  (Board had none at all), cards showing title *and* preview with a two-line clamp, and the chrome
  in two placements. Then the timeline feed, which brought the **first thumbnail consumer** —
  `?kind=thumb` now exists on both the desktop blob route and the Android `fmblob://` handler (both
  had a parsed-and-discarded query string; the phone's was the `unused variable: query` warning our
  release build printed) — and gave `AssetMissing.svelte` its first caller.
  **Still open:** **the read view still points at full blobs**, so `render.ts:407`'s renderer-kill
  is *narrowed to the feed, not closed* — converting the read view is the larger Android win and
  wants its own measurement; the calendar's urgency is still a colour with no second carrier;
  `data-type` is still inert, so a note and a discussion look identical; and five of seven renderers
  still hand-pick spacing near the token scale without matching it.
  **The landmine for the rest:** there is still no virtualisation anywhere. The feed covers itself
  with a visible 30-post window and a button; anything else added per-card has no such cover and
  multiplies by the whole result set.

- **`libwhisper-server.so` is not 16 KB aligned, and every other bundled library is.** Measured on
  the 2026-08-30 release APK: our own `libformicaria_mobile_lib.so` and all fifteen llama/ggml libs
  report `LOAD align 0x4000`; the prebuilt whisper binary reports `0x1000`. `ci/android-release.sh`
  warns and does not fail. Google states 16 KB page size as a *device* property, so on a device that
  uses it the loader can refuse that library — which would take out **audio transcription only**,
  leaving the rest of the app working, and would look like whisper silently never starting. Not
  investigated: the fix is in how that binary is produced (`ci/android-stage-whisper.sh`), not here.

- **Neither new speech model has run on the phone yet** (2026-10-18). `ggml-base` is base.en's size,
  so it should pass the same admission gate; `ggml-small` (*Better listening*) needs ~488 MB + 300 MB
  headroom beside the text model, on a phone that has already said "not enough memory". When it does
  not fit, the gate refuses whisper and transcription stays off for that start — it never takes the
  assistant down — but nothing yet *tells the person* that better listening is why. Measure on the
  device (`phone-test`) before recommending it there. Also untested anywhere: Windows' `-l auto`.

- **Dictation is not streamed, and is unmeasured on the phone** (2026-10-18). The words arrive after
  **Stop** — 13 s for 2 minutes on the laptop; on the Dimensity 7300 base may be slower than real
  time. If it is, the fix is to send ~30 s pieces while listening (split on a pause, not mid-word),
  not a smaller model. A five-minute dictation stops itself (`DICTATION_SECS`).

- **The phone shell has one clippy warning `-D warnings` would fail on**: `body` unused in
  `blob_response` (`mobile/src-tauri/src/lib.rs`). Older than 2026-10-18; no gate runs clippy there.

- **Changing a `VaultAccess` method signature breaks the phone, and nothing local tells you.** The
  trait is Myrme's since 2026-10-18 (`fm_agent_run::fmserve`, in its `docs/context/contract.md`), so a
  change arrives with a pin bump and compiles in `pixi run ci` through `fm-serve`; its second
  implementation lives in `mobile/src-tauri/src/agent.rs`, in a crate
  **deliberately excluded from the workspace** so a contributor with no Android toolchain still gets
  a green gate. So `cargo test --workspace` compiles the trait and never the impl, and `pixi run ci`
  passes while the phone will not build. Demonstrated 2026-08-30: `792d819` added `origin: &Origin`
  to `create_proposal` and the mobile impl went unfixed for three commits, surfacing only when
  someone actually built an APK. **After touching that trait — or after a `pixi run myrme-bump` —
  run `pixi run -e android android-check`** (or a full `android-release`). The same hazard applies to any trait a workspace
  crate declares and the excluded mobile crate implements.

- **Excalidraw reads `--border-radius-md` / `--border-radius-lg`, which `app.css` does not define**
  (we use `--radius-*`). A user theme that sets the `--border-radius-*` spelling will silently
  restyle the whiteboard and nothing else — verified by reading
  `ui/node_modules/@excalidraw/excalidraw/dist/prod/index.css`, which declares no `--bg`/`--text`/
  `--accent`/`--surface` of its own. This is the concrete reason the theme surface is a *documented
  list of names* (`appearance.ts`'s `SUPPORTED`) rather than "any custom property you like".


- **A jsdom test can never see a Content-Security-Policy, so a policy can forbid a shipped feature
  and every test still passes.** Found 2026-08-29: the app policy carried `frame-src 'none'` while
  `ui/src/lib/render.ts` renders every PDF in an `<iframe>` at `/api/blob/…`, so **no PDF had ever
  rendered** — desktop or phone, both policies had the clause. The symptom is a broken-document
  placeholder: nothing throws, nothing logs where a user looks. `render.test.ts` asserted the
  `<iframe>` element and passed the whole time, because Vitest's jsdom applies no CSP; meanwhile two
  user-facing strings said PDFs were *"stored, opened and shown"*. Fixed and pinned by
  `the_policy_lets_the_read_view_frame_its_own_pdf` in `crates/fm-serve/src/main.rs`
  (`decisions.md#ui` — *the read view may frame its own blob*).

  **The lesson: a CSP clause is a claim about what the app is permitted to do, so it has to be
  tested against the real response header, server-side.** Any UI test that renders an element the
  policy governs — a frame, a worker, a `blob:` URL, a font — is testing the element, not the
  permission. The rest of the policy is *only* covered by
  `every_response_carries_a_policy_that_stops_a_note_phoning_home` and this new sibling; anything
  they do not assert is unverified.

  Two clauses are load-bearing and currently unasserted anywhere: **`worker-src`** (Excalidraw's
  pica resize worker) and **`font-src`** (KaTeX's bundled woff2). Both fail the same silent way.

- **A quadratic hides at the size you develop at.** The full index rebuild was O(n²) from the
  start and nobody saw it, because at a few hundred notes it is milliseconds. Measured 2026-07-20
  at the size the project claims to support: **2 500 notes 2.2 s, 5 000 notes 10.3 s, 10 000 notes
  54.7 s** — ~5x per doubling — and 169 s for three vaults, against a MASTERPLAN budget of
  "reindex < 10 s @ 10k". Cause: two unindexed scans per note (`forget_path` deleting by
  `objects.path`, which had no index, plus a `DELETE FROM fts` against an `UNINDEXED` id).
  After: **0.29 s at 10k, 0.87 s for 3x10k**, with a flat per-note cost.

  The lesson for the next one: **assert the shape of the curve, not a duration.** A wall-clock
  budget at 10k would have caught this only if someone had thought to write it at 10k; the
  linearity test (`crates/fm-core/tests/perf.rs`) compares per-note cost at 2k against 8k and
  fails at ~4x, which is what quadratic looks like at any absolute speed.

- **Before optimising, measure — then measure again after the first fix.** The first fix here
  (skipping the redundant FTS delete) was correct, reasoned from the code, and moved 10k from
  54.7 s to 38.1 s while leaving the curve quadratic. It looked like progress and was not the
  cause. Three separate profiling attempts were wrong before reading the loop body settled it:
  SQLite itself does the same 10 000 inserts in **0.03 s**, which is what proved the problem was
  never the database.

- **`pixi run` costs ~1.4s whenever its activation cache is cold**, against 0.07s warm — and
  `--frozen` does *not* avoid it. Measured 2026-07-20 while hunting startup time. This is why
  `packaging/formicaria.sh` execs `target/release/fm-serve` directly with the env's `bin` on PATH
  instead of going through `pixi run app`: the server itself binds in 35–43ms, so pixi was ~97% of
  a cold launch. **Beware measuring this by alternating the two forms** — the first attempt
  "proved" `--frozen` was faster purely because plain always ran first and warmed the cache for
  it. Time each form cold, separately, or the answer is an artefact.

  What activation actually supplies at runtime is `PATH` and nothing else that matters: no
  `LD_LIBRARY_PATH` is set at all, `git` comes from `/usr/bin`, and `pdftotext`/`vipsthumbnail`/
  `restic` run from the env's `bin` with PATH alone (conda binaries carry their own RPATH). The
  rest is the conda *build* toolchain, which a running server has no use for. The dev tasks still
  go through `pixi run`, and must — they build.

- **You cannot verify a UI change by grepping the APK — Tauri brotli-compresses the embedded
  frontend.** There is no `assets/*.js` in the APK at all: `frontendDist` is compiled into
  `libformicaria_mobile_lib.so` and compressed, so `strings` finds *zero* UI text (checked
  2026-07-20 — `asset-missing-inline`, `From the library` and even `svelte` all return 0 hits in a
  binary that certainly contains them). The `.so`-grep that caught a phantom fix on 2026-07-19
  worked because that string was **Rust**, and generalising it to UI strings would silently
  "prove" every frontend change missing. Verify instead that the string is in `ui/dist/assets/*.js`
  **and** that `ui/dist` is older than the APK — that pair is what shows the bundle was embedded.

- **`pixi run ci | tail` reports the exit code of `tail`, not of CI.** A piped gate always looks
  green: on 2026-07-20 a failing test (221 tests, 1 red) was reported as "exit code 0" because the
  pipeline's status is its *last* command's. Run `pixi run ci` unpiped, or append
  `; echo "exit: $?"`, and read the count — never trust the exit status of a pipe.

- **The manual tab does not keep the server alive, and that is deliberate.** With
  `FM_AUTO_SHUTDOWN` (which the shipped launchers set), the watchdog quits ~90 s after the last
  authenticated request. The manual makes none — `/manual/*` is served under `MANUAL_CSP`, whose
  `connect-src 'none'` provably forbids it calling anything. So closing the *app* tab while leaving
  the *manual* tab open stops the server, and the manual tab then breaks on its next navigation.
  **Do not "fix" this by injecting a heartbeat into the book**: that would make the manual a live
  client of the vault API, which is exactly what `connect-src 'none'` exists to prevent. Reopen the
  app instead.

- **The busy-port probe identifies formicaria, not *which* formicaria.** `serving_formicaria`
  asks `/api/alive` and trusts a `HTTP/1.1 200`. With two unpacked copies on one machine, launching
  the second opens a browser at the first — which is right for the common case (a second
  double-click) and wrong for the rare one (two installs, two vaults). The message says "if that is
  a different copy, quit it first", which is the honest half-fix; a real one needs `/api/alive` to
  carry something identifying, and it must not be the vault path — `/api/config` is in
  `REMOTE_DENIED` precisely because that discloses the host's absolute paths to a paired device.

- **`tauri icon` rewrites `icon.icns` non-deterministically** — recorded once, above, with what
  the script now does about it. (This was the second copy of the same finding; the two drifted, and
  the shorter one was the one people read.)

- **Line endings are LF, and both halves matter.** `from_file` tolerates CRLF because a
  Windows editor produces it; the repo's `.gitattributes` (`* text=auto eol=lf`) stops git
  producing it in the first place; and `ensure_repo` writes `*.md merge=fm text eol=lf`
  into every vault for the same reason. Remove any one and Windows breaks *silently*: the
  loader is deliberately tolerant, so unparseable notes don't error — they vanish, and the
  vault opens empty. That is exactly how CI found it (all eight `e2e_vault` tests at once,
  because they're the only ones reading committed fixtures rather than writing their own).

- **`.desktop` has no relative `Exec`** — it must be absolute, so the entry cannot be a
  static file in the repo. It was one, carrying `/home/<the author>/...`, which meant every
  clone got a launcher into a stranger's home *and* a rename silently rewrote the path to
  somewhere that didn't exist (the file looked right and launched nothing).
  `packaging/install.sh` now **generates** it from the real checkout path. Moving the repo
  = re-run `install.sh`; there is no fixing it from inside the file.

- **`fm-cli` does NOT front `fm-app` — the command logic is forked in two.** Despite the
  overview's "one command library behind two frontends" framing, `crates/fm-cli/Cargo.toml` has
  **no `fm-app` dependency** and `fm-cli/src/main.rs` reimplements the commands against `fm-core`
  directly (e.g. `Cmd::Add` at `main.rs:131-146` rebuilds ingest instead of calling
  `commands::ingest`). Only **`fm-serve`** is a thin frontend over `fm-app::commands`; and
  `fm-serve::api()` itself is not "thin over `MultiStore`" — it dispatches over `Mutex<Vaults{
  MultiStore + Vec<VaultConfig>}>` with a documented single-lock discipline (`main.rs:31-37`) and
  a dozen arms that reach around the `Store` trait to per-vault paths. So there are **two** command
  surfaces today, and any new frontend (the planned mobile bridge) is a **third**. *(Half
  fixed 2026-07-18: `fm_app::dispatch` shipped and `fm-serve` is now a transport shell over
  it — so there are **two** surfaces, not three-in-waiting. `fm-cli` now depends on `fm-app`
  and shares its command *functions* rather than rebuilding them; it deliberately does not
  route through `dispatch`, which is a JSON wire surface — see `decisions.md`.)* Track M's
  ruling 1 (extract `fm_app::dispatch`) exists to collapse these. **This trap has no expiry —
  corrected 2026-07-19.** It previously read "until it lands", which invites a reader to wait for
  a convergence that was ruled *against*: `decisions.md` settled on one command **library**, not
  one command **door**, so `fm-cli` sharing `commands::*` while not routing through `dispatch` is
  the intended end state. What remains permanently true is the operational half: a change to a
  command's behaviour must be made where both callers see it, or they drift. Found by the
  2026-07-18 mobile-port audit. *(`crates/fm-cli/src/main.rs:7-8` still asserts the retired debt
  in source — fix it there too, or a cold reader who checks the code finds it reasserted.)*
- **`pixi run build` must build `fm`, not just `fm-serve`.** `ensure_repo` installs the
  `.md` merge driver by pointing git at the `fm` binary **beside the running one**, and
  deliberately installs nothing when it can't find one. So a build task that ships only
  `fm-serve` makes the merge driver silently never install — every concurrent edit then
  conflicts on the `updated:` line, i.e. the single thing Phase 1 exists to prevent, with
  no error anywhere. It was like this for a whole phase and every test passed, because the
  tests build `fm-cli` themselves. **Only a clean release build finds this.** If you ever
  split the workspace or trim the build task, this is what breaks first and quietest.

- **Sandboxed Bash fails** in this environment with a seccomp/`setgroups`
  error. Run shell commands with `dangerouslyDisableSandbox: true`.
- **The desktop launcher runs a PREBUILT binary and never recompiles.**
  `pixi run app` execs `target/release/fm-serve` + the built `ui/dist` as they are
  on disk — that's what makes the icon start instantly. So a backend change you
  just made is **invisible** to the owner until someone runs `pixi run build`
  (this bit us on 2026-07-16: a query-layer filter looked unimplemented for an
  hour). `pixi run serve` rebuilds debug and hides the trap. **Run `pixi run build`
  before asking the owner to verify anything**, and check
  `stat target/release/fm-serve` against your edit when a fix "didn't work".
- **Toolchain is not on PATH.** `cargo/node/pnpm/mdbook/restic` live in
  `.pixi/envs/default/bin`. Use `pixi run <task>` or
  `pixi run -e default <cmd>`; a bare `cargo`/`pnpm` in a background shell will
  be "command not found".
- **`fm-serve` env vars:** `FM_VAULT` (no default — unset means the first-run screen), `FM_UI_DIST` (default
  `ui/dist`), `FM_ADDR` (default `127.0.0.1:8765`), `FM_OPEN` (xdg-open the
  browser), `FM_RESTIC_REPO` / `RESTIC_PASSWORD` (the **media** backup tier only —
  the notes tier needs neither).
- **`fm-serve` is only partly tested.** The blob route now has real response-path tests
  (a listener on port 0, a live socket: sniffed type, the `nosniff`/attachment allowlist,
  `Range`/206/416, 404) and the query-args split has unit tests. Everything else — the CSRF
  guard, the `Host` guard, static serving, the watchdog — is still exercised only by hand,
  and every UI test runs against `mock.ts`. Narrower than it was; not closed.
- **SQLite has no `busy_timeout`/WAL**, and every `fm` CLI command takes an
  exclusive write lock — so the CLI races a running server. Found by the
  2026-07-17 audit.
- **The API silently accepts malformed JSON.** `api()` does
  `serde_json::from_slice(body).unwrap_or(Value::Null)` (`fm-serve/src/main.rs:164`)
  and `s(k)` then `unwrap_or("")`, so a client bug arrives as an **empty-string
  arg**, not an error. This bit during verification (a bad test body became
  `set_git_remote("")`, and `git remote add origin ""` *succeeds*, leaving a
  remote whose `get-url` reports its own name). `set_remote` now refuses a blank
  URL; other commands are still exposed to this.
- **Path traversal** on the static route is rejected with 400 — verify with
  `curl --path-as-is` (plain curl normalizes `../` client-side and hides it).
- **Renderers:** no `todo/doing/done`, no scheduling literals — CI grep
  (`ci/checks.sh`) will fail the build.
- **`fm_core::git::<fn>` outside `fm-core` fails the build** (`ci/checks.sh`) — call
  `fm_core::vcs::` instead. `git.rs` shells out and there is no `git` binary on Android, so
  naming a backend at a call site is how the phone ends up reporting "git not installed" while
  carrying a working libgit2. It happened **twice** (history, then the whole proposal
  lifecycle), because a unit test cannot catch a caller that never calls. Shared *types*
  (`Accepted`, `Identity`, `Pulled`, `Probe`, `HelperAdvice`) are UpperCamel and pass; the
  genuine "is there a git **binary**" questions (`available`, the credential helpers) are
  allowlisted by name.
- **Every NotePanel pane mounts its own `<svelte:window onkeydown>`**, so a key
  press is heard by *all* panes in the trail. Pane-scoped shortcuts must go
  through `ownsKeys()` (focus inside some pane → only that pane acts), or you get
  the bug Escape-exits-edit had: pane 1 closing the trail while you leave pane 2's
  editor.
- **The note trail is now a peer grid column, not a modal overlay** (de-modalized
  2026-07-17). The board stays live beside an open note and no backdrop dismisses it —
  close with the ✕ button or Escape (`NotePanel.onPaneKey`). Deliberately **left
  conservative**: `App.onGlobalKey`'s `if (openIds.length) return` still suppresses the
  app-level `1/2/3`/`c`/`/` shortcuts while a note is open, so those don't drive the view
  beside it. Making them focus-aware is the *pane-grid* rabbit hole the workspace design
  explicitly rejected — do not open it without a reason the two-region layout can't meet.
- **Assets are excluded from `board`/`agenda`/`recent`** (`Predicate::Kind`), so a
  board grouped by `type` has only a `note` column *by design* — don't "fix" it.
  Keep `search`/`gallery` seeing assets: search is the only way to find a PDF by
  its extracted text, and the `/` menu's asset insertion rides on it.
- **`mock.ts` state leaks across tests in a file.** `bodyOverrides` and the `seq`
  counter are module-scope, and vitest isolates per *file*, not per test — so
  `App.flow.test.ts`'s edit walk rewrites the GAE note's body for every test
  after it. Anchor a later test to a note the walk doesn't touch, or add a reset.
- **A NUL byte makes a source file binary, and `grep` skips a binary file in silence.**
  `SkippedPanel.svelte` carried a literal NUL inside a template literal, so `file(1)` called it
  `data` and **every `ci/checks.sh` sweep over `ui/src` passed over it without a word** — hiding a
  `76vh` from the guard written specifically to catch it. Escaped to `\0` on 2026-09-01 (same
  value), and every sweep in that section now passes `-a`. The general rule: a repo-wide `grep`
  guard that omits `-a` is making a claim it has not checked, and it fails *open*. Same class as
  the `fm-query` filter that a trailing comment used to disarm.

- **jsdom has no layout.** `scrollTo`/`getBoundingClientRect`/`IntersectionObserver`
  are absent or stubs, so guard them (`el?.scrollTo?.(…)`) the way the
  `localStorage` reads are guarded — an unguarded call is an unhandled rejection
  in the suite and a real crash in any browser that lags the API.
- **Do not add fs/db to `fm-query`** — compile-time + CI enforced.
- **Commit discipline:** solo repo, work on `main`, no branch/PR ceremony — but
  commit **only when the user asks**.
- **`vault/` is gitignored** (the knowledge vault is its own repo). Test
  fixtures under `crates/*/tests/fixtures/` are NOT the root `/vault/` and are
  tracked.

## External facts (dated — re-verify, never trust the date alone)

- **`macos-latest` is macOS 26 (Tahoe) as of 2026-09-09.** Read off a rung-5 log: Homebrew poured
  `arm64_tahoe` bottles. It matters because that image's **awk enforces POSIX on `-v`
  assignments** where gawk, mawk and busybox awk do not — which is what killed rung 5's second
  ever run (`ci/ios-inject-plist.sh`, fixed the same day, and `ci/checks.sh` now refuses the
  construct textually because no awk here can refuse it behaviourally). Rung 5's only green run,
  2026-09-03, was on the previous image. **Anything an iOS rung "proved" before 2026-09-09 was
  proved against a different macOS**, and the runner image moves without notice.

**The rule that created this section: any external claim gets a date and a re-verify command, or
it does not go in.** The corpus previously carried *"once `gix` push ships"* as though it were a
schedule, for an upstream issue that has been open for years.

All verified **2026-07-19**.

0. **VERIFIED ON DEVICE 2026-07-19: there is no `git` binary on Android.** Previously sourced
   from platform docs and asserted throughout `docs/context/`; now confirmed by running
   `command -v git` on a user's phone (`git: inaccessible or not found`). formicaria's core,
   cross-compiled and pushed to `/data/local/tmp`, captured/listed/searched notes there with no
   git present and created no `.git` — so the capability model degrades exactly as designed.
   See `sessions/2026-07-19-the-core-on-the-phone.md`. This is the premise the whole libgit2
   decision rests on, and it is no longer an inference.
1. **`gix`/gitoxide push is still unimplemented.** Re-verify via gitoxide's `crate-status.md`,
   **never** by the existence of a `gix::push` module — that name is the `push.default` config
   enum and will fool the next checker. Consequence: the pure-Rust escape is closed, and any
   `gix` backend means hand-writing `send-pack`.
2. **conda-forge ships all four `rust-std-*-linux-android` targets, and no NDK/SDK.** Re-verify:
   `curl -s "https://api.anaconda.org/search?name=rust-std" | grep android`. The only `android-*`
   hits on anaconda.org are unmaintained personal channels (`rodgomesc`, `kivyschool`) — not
   something to stake a decade on. So the pixi gap is **NDK + SDK only**.
3. **`bundled` rusqlite (`crates/fm-core/Cargo.toml:18`) needs an NDK sysroot** regardless of any
   git decision. "Avoid C cross-compilation" was never a live argument for any backend option.
4. **Inside a pixi env, a misconfigured Android toolchain produces GREEN builds.** `c-compiler`'s
   activation always sets `CC`, so `cargo check -p fm-core --target aarch64-linux-android` exits
   **0 with no NDK installed** and deposits an **x86-64** `sqlite3.o` into the `aarch64` tree.
   `cargo build` does not catch it either — no workspace crate declares `crate-type`, so these are
   rlibs and rlibs never link. **Assert an artifact fact, never an exit code:** build a linking
   target (`-p fm-cli`) and check `readelf -h` reports AArch64.
5. **conda's `c-compiler` activation breaks Android cross-compilation, and the per-target
   override does not rescue it.** Found 2026-07-19 while getting the first ARM build green.
   The activation exports host flags — `CFLAGS=-march=nocona -mtune=haswell … -isystem
   <env>/include`, plus `CPPFLAGS`/`LDFLAGS` pointing into the x86-64 environment — and the
   `cc` crate applies `CFLAGS` and then *appends* `CFLAGS_<target>`, so setting the specific
   one does **not** win. The Android clang receives an x86 `-march` and refuses to compile
   SQLite, with a wall of flags that look like ours and are not. **Fix: empty `CFLAGS`,
   `CPPFLAGS` and `LDFLAGS` in the android environment** (`pixi.toml`,
   `[feature.android.activation.env]`), which is safe because every C compile in that build
   targets the phone. Same root cause as trap 4 below — conda's C activation is host-shaped —
   but the opposite symptom: this one fails loudly, that one passes green and wrong.
6. **`git2`'s `https` feature needs `vendored-openssl` on Android.** There is no system
   OpenSSL to link against, so `openssl-sys` fails outright (`$TARGET =
   aarch64-linux-android, openssl-sys = 0.9.117`). Building it from source is what GitSync
   ships for the same reason — and it puts a *second* vendored C blob under a licence its
   `-sys` crate does not declare, which is why `ci/checks.sh` guards `openssl-src` too.
7. **Android loopback is not sandboxed.** Any app holding `INTERNET` can reach a localhost
   listener. `fm-serve`'s Host/Origin guards are a *browser* threat model and do not apply.
   **Never ship `fm-serve` as a TCP listener on a phone** — the on-device-server fallback needs a
   per-launch bearer token before it is even a candidate.
6. **`config_dir()` does not compile for Android.** `crates/fm-app/src/vaults.rs:239-257` has
   three `#[cfg]` arms — `linux`, `macos`, `windows` — and no fallback; Android's `target_os` is
   `"android"`, so every arm is skipped. The first Android build fails in the file the dispatch
   extraction created. Precondition, not a follow-up.
7. **`git.rs` has no `clone`.** Thirteen public fns, none of them clone. Every plan document that
   frames M1 as a *port* is wrong: it is new code on every possible backend.
8. **Executing a bundled binary is possible on Android, impossible on iOS.** Android 10+ blocks
   `exec()` from the app's writable home directory (SELinux drops `execute_no_trans` for
   `targetSdk ≥ 29`), but `nativeLibraryDir` under `/data/app` stays executable — hence the
   `lib*.so` naming trick plus `useLegacyPackaging = true`. iOS forbids it outright (no
   `fork`/`exec`, mandatory code signing, W^X). Consequence: any binary-shipping design is
   **Android-only forever**. Struck as an option anyway — see `decisions.md` 2026-07-19.
9. **A bare remote whose `HEAD` names a branch it does not have clones to a silently empty
   vault.** Found 2026-07-19 by making the mistake in a verification script: `git init --bare`
   sets `HEAD` from this machine's `init.defaultBranch` (`master` here), so pushing to `main`
   leaves `HEAD` dangling. `git clone` then checks out an empty `master`, `origin/main` exists
   but is not checked out, and **the user gets a registered vault with no notes and no error** —
   git behaved correctly, and nothing in our stack is wrong. Hosted remotes set `HEAD`
   properly, so this bites **self-hosted** ones, which this project treats as first-class. Fix
   on the server (`git symbolic-ref HEAD refs/heads/main`). Worth a check in `clone` if it ever
   bites someone real: a clone that checks out nothing while the remote *has* branches is
   reportable, and today it is indistinguishable from cloning a legitimately empty repo.
10. **Syncthing is not a viable mobile backend.** Syncthing-Android was discontinued 2024-10-20
   (a Google Play storage-permission fight); the surviving fork went through an opaque
   signing-key handover that triggered an F-Droid security investigation. iOS never had an
   official app and **persistent background sync is structurally impossible there**. This does
   not retire the "design against Syncthing's profile on paper" hedge — a paper target has no bus
   factor — it **validates git as the coordinator**: fetch/merge/push is a discrete resumable job
   that fits every budget both OSes grant; a P2P mesh fits none.

- **The phone's 41 duplicate copies have no identified trigger.** 20 message bodies exist 2–6 times
  each in `formicarium-vault`, every copy a `role: message` agent command (`… /search`,
  `… /transcribe sha256:…`). The reply path is therefore implicated, but *what* re-sent them is
  unknown — a user retrying an unanswered command and a resend loop in the send path look identical in
  the notes themselves. `created` on each copy is the next evidence: identical `created` across a
  family means one write fanned out; distinct `created` means separate sends.

- **Testing Library's async default was shorter than a loaded machine needs.** Adding one test file made
  an unrelated one fail: `findBy*` retries for 1 s, and a full `App` mount in jsdom under parallel load
  exceeds that. It reads as cross-file state leakage, which vitest already isolates per file — so the
  hunt goes to the wrong place. `ui/src/test-setup.ts` sets `asyncUtilTimeout: 5000`. Suspect this
  first when a test fails only in a full run.

### `has_conflict_markers` hardcodes seven, and a vault can ask git for fewer

`merge::has_conflict_markers` — the **one** definition of "still conflicted", used by the conflict
list and by the guard that refuses to stage marked-up text — tests `starts_with("<<<<<<<")`. Git
takes `conflict-marker-size` from `.gitattributes` and honours it, and `write_gitattributes` only
ever *appends*, by design, because Track V's whole case is a repo you already own. So on a vault
carrying `* conflict-marker-size=3`, the driver is handed `%L=3`, git writes `<<< ours`, and
`has_conflict_markers` answers **false**: `commands::conflicts` omits the note, and
`resolve_conflict(_, _, Keep::Edited)` stages a body containing `<<< ours` as the note's content —
the exact failure that definition exists to prevent.

**Pre-existing**, found by the §2.14 audit (2026-09-08). Not fixed there because the honest fix is a
run-length rule (`<{3,}`), and loosening the tolerance is a decision of its own: the doc on that
function deliberately requires both an opening *and* a closing marker so that a note **writing
about** merges is not flagged, and this repo's own notes do that. `>>> ` is also a Python prompt.
Whoever fixes it should extend `sentence_merge.rs`'s `a_marker_of_any_size_still_owns_its_line` to a
size **below** seven — it currently runs 7/12/32, so its closing assertion passes for the wrong
reason.

### `settle_the_paths_libgit2_merged_itself` stages before it checks the outcome

`git_native.rs`'s second merge loop calls `index.add_path` unconditionally and only then tests the
outcome, where its sibling 120 lines above puts the `add_path` inside the `Clean` branch. On a
conflicted outcome the path is staged at stage 0 with its markers, so `conflicts()` — index-derived
— reports nothing for it and the next auto-commit could commit `<<<<<<<` as a note's content.

**Not simply the sibling's fix.** That loop handles paths libgit2 merged *itself*, so the index has
no conflict stages to leave standing; skipping `add_path` would leave the index holding libgit2's
answer while the working tree holds ours. Marking it unmerged means *creating* conflict stages,
which is a merge-index change and not one to smuggle in beside a formatting feature. The audit could
not construct a reaching input (a clean whole-file libgit2 merge implies a clean body merge on these
inputs), which is why this is recorded rather than urgent.

## Following a diet or a regime — where it stands (2026-10-12)

`fm-app/src/plan.rs`, `shipped/plans.json`, `ui/src/lib/plan/`; ruling in `decisions.md#data`.
Seen in a browser against the real core at 1280 and 360 wide; **never on a phone**.

- **An entry's kind of activity is `counts_as`, not `kind`.** `kind` on any note answers with the
  note's own kind, so a filter on it matches nothing. Found by a test that counted no minutes.
- **A view's name is unique across the app**, so the two tabs are *Diet* and *Regime*; two views
  both called *Plan* resolve to the first.
- **The week is Monday to Sunday, measured up to the day asked.** A weekly check reads "so far"
  until Sunday and is only called under or over once the week is done.
- **A share of energy needs energy.** A day whose entries carry no `kcal` has no share and shows
  "nothing logged", as does a day with no entries.
- **A fasting day is measured against `p_energy` on the plan's note**, the estimate the person saw
  when they followed it — not one recomputed from a profile changed since.
- **Stopping sets the note's last day to yesterday**; following two options in one group means
  the later start wins.
- **The stand-in backend measures almost nothing** (`mockPlan.ts`: a day's sum, kept days). A UI
  test proves the screens, never a formula; those are `plan.rs`'s unit tests and
  `tests/plan.rs`.
- **Links out** ("How to do it", sources) are plain links opening a new tab. Whether the Android
  shell hands them to the browser has not been tried.
- **Adding an option** is an entry in `plans.json` plus a row in `sources-2026-10-11.md`. A new
  *kind* of check is an arm of `measure` and a decision.

## Weight and routines — traps (2026-10-12)

- **A value with `log:` on it is not in `of` or `rows`.** A trends screen that asked "is anything
  logged" by `of` alone said *nothing logged* over a week of weighings; it also asks whether the
  picked value has any.
- **`plan_base` matches every program note**, any group's. `log_days` uses it when a view reads a
  second log, so it now drops programs that are not its own log's — without that, a training
  program's numbers became food targets (pinned in `tests/log.rs`).
- **The profile note's `weight_g` is stale by design** once a weighing exists; read the weight
  from `plan_profile`, never from the note.
- **A routine's sets have no `start`.** Anything that lists a log's entries without asking for a
  day sees them: `log_recent` does, which is harmless (they are offered as things done before).
- **The weekday is the device's**, worked out in the UI from today's date; the core stores the
  three-letter English names and gives them back as written.

## Times, the diet on the day, nutrients, ranges — traps (2026-10-12)

- **An entry's `start` may now carry a time.** Anything that compares it to a day must take its
  first ten characters (`dayOf` in `units.ts`); the stand-in backend compared whole strings and
  lost every timed entry until it did.
- **`amount_min_g` and `amount_max_g` begin with `amount_`.** The day screen found "the amount"
  by that prefix and would have shown the least as the amount.
- **A fast needs both ends.** No timed entry with energy on the day before, or on the day: the
  check reads *nothing to measure*. Monday's reaches back to the Sunday before the week.
- **5 kcal is what ends a fast** (Gill and Panda); the count of occasions on the Day screen uses
  no such floor, so a black coffee is an occasion and does not end a fast.
- **The nutrient references are a table in `nutrients.rs`**, in each key's own unit. A slip of a
  thousand there tells someone they lack a vitamin; the unit test pins the ones most looked at.
- **A screen test that asserted right after a toast** raced the day's reload once the day began
  asking for the plan too; it waits now.

## Menu and packaged foods — traps (2026-10-12)

- **The Menu asks for its own days**; the pane's sheets tell it something was written through a
  counter (`wrotes`), not through the view's feed, which does not change for a planned entry.
- **The shopping list is a snapshot**: a note written once from the menu as it stood.
- **A product's values are per 100 g on a note that is not an entry.** `log_products` takes every
  whole-number property whose key ends in `_mg` or `_ug`, and `kcal`; `serving_g` and `barcode`
  are deliberately not among them.
- **A typed label states salt; the note keeps sodium** (÷ 2.5). Reading the note's `sodium_ug` as
  salt is off by that factor.
- **A barcode of 12 digits and the same with a zero in front are one product** (`sameCode`).

## The barcode look-up and the kitchen — traps (2026-10-12)

- **The request is made by the shell, never by `fm-app`.** `product.rs` gives the address and
  reads the answer; `fm-serve/src/products.rs` and a branch of the phone shell's `fm` command call
  `fm_fetch::request`. The phone branch is behind `feature = "update"` because that is what
  brings `fm-fetch` in; a build without it answers that it cannot look products up.
- **The phone shell is not in the workspace**, so the gate does not compile that branch. Check
  it by hand: `pixi run -e android sh -c 'cd mobile/src-tauri && cargo check --target
  aarch64-linux-android'` (seconds once its target folder is warm). Passed 2026-10-12.
- **Version 3.6 of their API answers an empty nutrition block**; the address says `v2`. A guard in
  `ci/checks.sh` fails on any other Open Food Facts address.
- **They answer sodium in grams**; the note keeps micrograms and the form shows salt.
- **A kitchen item is matched by its exact name**, case aside.

## Carried recipes — traps (2026-10-12)

- **A serving of a carried recipe is an entry with no amount** and a source of `nhlbi/<id>`. It
  must not carry `servings_pct`: that key makes the sheet look for one of the person's own
  recipes by `recipe/<word>`.
- **Its values are missing where the page gave none** (fibre for 11 of 54, potassium for 12), so
  a day with one reads "from n of m entries" for those.
- **The file is made by `ci/pack-recipes.py`** (about 60 polite requests); the build only reads
  it. Regenerating it changes `seen` and nothing else unless the site changed.

## A flaky gate: three locks over one environment (fixed 2026-10-12)

`fm-app`'s unit tests in `secrets.rs`, `dispatch.rs` and `vaults.rs` each locked "the
environment" with a mutex of their own, while setting the same process-wide variables. About one
run in six, a secrets test and a backup-status test moved the config directory under each other.
They share `vaults::ENV_LOCK` now (ten runs of ten clean). **A new test module that sets an
environment variable takes that lock, not one of its own.** The owner had seen runners fail and
pass on a re-run; this is one cause, and not necessarily the only one.

## A docs edit that failed unseen (2026-10-12)

A step that edited the docs and then ran the gate in one background command failed at its first
assertion; the gate ran anyway, its result was read, and the commit message claimed docs that
were not there. **An edit script's own exit is checked before anything is built on it**, and a
commit message lists only what `git diff --stat` shows.

## Reading a barcode from a photograph — traps (2026-10-12)

- **No camera permission is declared, on purpose.** The picture comes from a file input with
  `capture`, as *Take a photo* does; declaring CAMERA would make both prompt first
  (`NotePanel.svelte`'s note says why).
- **The reader's WebAssembly must come from the app** (`scan.ts` overrides `locateFile` with
  Vite's `?url`). Its default is a CDN the phone's content policy blocks.
- **Tested only with a drawn EAN-13** in headless Chromium against the built program. A real
  photograph — skewed, blurred, on a curved pack — has not been tried, nor any phone.
- `svelte-check` counts more files since the dependency came in (its type files); that is not a
  regression.

## A second flake, seen once: Vitest closing a worker while a console line was in flight (2026-10-12)

One run of the gate ended `116 passed, 870 passed, Errors 1`: *"EnvironmentTeardownError: Closing
rpc while onUserConsoleLog was pending"*, attributed to `App.features.test.ts`. No test failed;
something wrote to the console as its worker was shut down, and Vitest counts that as an error.
Three runs straight after were clean, and the whole gate passed on the next try. **Not
diagnosed.** If it returns, look for work still running when a test ends (a timer or a request
that logs on completion) before reaching for a retry.

**Seen again on 2026-11-25, and this time diagnosed:** *"EnvironmentTeardownError: Cannot load
'/src/lib/charts/Line.svelte' … after the environment was torn down"*, from `App.oneBar.test.ts`.
Every test passed. Two of its tests opened the Food journal and ended on the tab count, while
`TrackerPane` (imported lazily by `Pane`) was still loading its charts. They now wait for `.tracker`
(`trackerDrawn`). **The general rule:** a test that opens something loaded lazily waits until it
has drawn before ending.

## Fitness: the week, the cards, the named options — traps (2026-10-12)

- **A weekly count stops at the day asked about.** It used to add up the whole week, whatever the
  docs said; a session logged for a later day counted "so far". Found by the test for the 4×4.
- **A named protocol is followed by the name it is logged under** (`named_days`): the activity's
  name, or the entry's title, case aside. "4x4" typed with a letter x is not "4×4 intervals" —
  the sheet offers the name as a chip so it need not be typed.
- **`exercises.json` has two fields that are the app's**, `equipment` and `area`, from two hand
  tables in `ci/pack-exercises.py`. An exercise with no row in them is left out, not guessed.
- **An Army card's `equipment_said` is often a sentence of its `about`**; the screen shows it only
  when it is not already there.
- **The NHS's terms**: unchanged text, "as at" its date, a link, set apart, the licence stated.
  Rewording any of it means the NHS may no longer be named — so a typo in it stays.
- **A pane is rebuilt when its tab changes.** State that must cross tabs is handed over by the
  pane's id (`carried` in `TrackerPane.svelte`), as the chosen day is.
- **Which film goes with which card is in `exercise-videos.json`** (`cards`, or `groups` for a
  whole drill), and so is their order. It is hand-kept data: about half the films did not match
  a card by name ("Bird dog" is the Army's "Quadraplex"). A card id that no longer exists fails
  `tests/log.rs`. Films are links, checked to exist on the file's `seen` date and no later.

## The card library (2026-10-16) — what it does not do yet

`plans.json`, `plan.rs`, `PlanScreen.svelte`; `decisions.md#ui`, 2026-10-16.

- **No Mediterranean card**: MEDAS's reuse terms are unconfirmed. Ask the PREDIMED authors before
  carrying the 14 questions.
- **Steps are typed in**, from Food → Trends; nothing reads a phone's step counter.
- **B12 in pregnancy** (EFSA 4.5 µg) is not used: B12 is stored in whole micrograms.
- **Kidney disease** leaves potassium and protein out rather than showing a stage-specific figure.
- **Trends are four weeks**, the week's average of a day number or the week's total; a longer span
  is not offered here (Food → Trends has 4 and 12 weeks for single values).
- **A flag changes the numbers of a card only when it is followed again**: a card already followed
  keeps the bounds on its note, except that a number a flag *hides* stops being measured at once.
- **Not seen on a phone screen**: the new library shelves, badges and the watch section.

## The disk fills, again and again (2026-10-23)

**The trap.** A development machine runs out of space every few weeks of work, and a clean build
then dies with *"No space left on device"*. Almost all of it is build output nobody needs:
`target/debug` (every feature set, every test binary, incremental state) is by far the largest,
then Myrme's `target/debug`, the phone shell's `mobile/src-tauri/target` (one tree per Android ABI)
and Gradle's `gen/android/app/build`.

**The fix is one command: `pixi run free-space`** (`ci/free-space.sh`). It deletes only regenerable
output, in this checkout and the sibling Myrme one, and **keeps `target/release`**, which the
desktop icon and the running assistant execute. The next `pixi run ci` is a cold build (minutes).

**Before a heavy build** — `pixi run ci`, a release, a phone build, a clean clone — check `df -h /`.
Under ~15 GB free, run `free-space` first. A clean clone also installs a second ~2.5 GB pixi
environment; build from a `git worktree` with this checkout's environment instead.


## Music — what is not built yet (2026-11-15)

`music-plan-2026-11-13.md`, Part 5, is the queue; these are the gaps a person meets today.
- **No multi-select, no sort control, no M3U8 out or in.** ⋯ on an album, an artist or all songs
  acts on all of them; a playlist is reordered one *Move up* / *Move down* at a time.
- **A playlist link to a note that is not a song** (or a song deleted since) is left out of its
  list and counted as *not in your music*; the line stays in the note.
- **The list costs a pass over the whole vault.** `log` does not reach the index (see *every logged
  entry still costs the board a read*), so `music_library` reads every note, not only the songs.
  Measured on a development laptop, release build (`cargo test --release -p fm-app --test perf
  the_music_library -- --nocapture`): **100 ms** for 5,000 songs beside 5,000 notes, 1.4x the
  board's cost per object; the test fails at 2.5x. The fix is the same `log` column. Rows are drawn
  only in view (a fixed 56 px row in `MusicScreen.svelte`); not measured in a browser with 5,000.
- **A file already in the library still gets a second asset note.** The sheet uploads first and
  compares the audio's hash after, so the duplicate song is refused but the upload made its asset
  note, as any re-uploaded attachment does (`assets.rs`, *a second ingest still makes its own asset
  note*). One blob, two cards behind it.
- **A song whose file is not on this device** (added on another one, over the git size limit) is
  listed like any other; pressing it shows *cannot be played here* in the player.
- **No gapless playback** (M5), and **two players can sound at once**: a song's note has its own
  `<audio>`, which the app's player does not pause.
- **Sound (equaliser, balance) and the level meter are computer-only**: built on Web Audio, silent
  for the phone's cross-origin file protocol, so not offered there. The meter and the bands are not
  asserted by a test (jsdom has no Web Audio); seen working only as far as a headless Chromium
  shows the deck. Once the graph is built the element stays routed through it for the session.
- **The slim bar coming back when the deck is scrolled away** rests on `IntersectionObserver`,
  which jsdom lacks, so `App.music.test.ts` only covers the fallback (a deck always in view).
- **Back closing an opened album, artist or playlist, the ⋯ sheet and Now playing** is the shared
  layer mechanism (`nav.svelte.ts`), not asserted in `App.music.test.ts`: history left by earlier
  tests made `history.back()` land elsewhere, so the tests use buttons.
- **On a phone, music stops when the app leaves the screen** (M4: a native player, later). Nothing
  of it has been tried on a phone; a large upload goes through the chunked path, untested with
  audio on a device.

## Music on the phone: songs saved before 0.60.7 in Ogg (2026-11-21)

- **A song kept *as the site serves it* in Ogg Vorbis on a phone before 0.60.7 may not play**: its tags
  were written with `lofty`, which rewrote the comment header to an exact 32 × 255 bytes ended by a page
  of one empty segment, and Android's player refuses it ("expected header type 5"). `fm_audio::write_tags`
  now writes only MP3 and M4A. Such a song is skipped (the player goes on to the next) rather than
  stopping everything; saving it again gives a good copy. The computer was not affected (its tags are
  written by ffmpeg).
- **The music player is gone through on both devices** by `ci/music-tour.js` (`usability-check`'s
  *someone listening to a playlist*, `phone-media-check`'s *music:* checks): songs one after another and
  every button of the deck.

## The shell: what it does not do yet (2026-11-22)

Built in this release (`decisions.md`, 2026-11-22, night, latest; `unifying-home-research-2026-11-22.md`
§10). From the parity list, the shell now has:
- backing up by itself, with *Back up now* and the sync chips and panels;
- conflicts, reminders and the manual;
- ＋ New's makes (board, discussion, paper, template);
- redo, the player bar, view controls, and *Bring into another note…*.

What `Pane` can ask of its page is held by `wired.parity.test.ts` (2026-12-18): an action dropped without a
written reason fails.

**Still not on the computer:**
- swiping between a group's views;
- dropping from a page into the front note;
- the bridge (ask the assistant about the front note);
- rebindable keys (`keys.ts` has no effect on the feature pages).

**The phone keeps its own bar of tabs.** Home and the Journal are tabs there, and Home opens first; the
shell's bottom bar is not built. **The older frame is not deleted (P2d)**: the phone still runs it.
**Spaces, making your own views and your own kinds** are P3 and P4. On the phone, compared with the
older frame on a tablet, there is still no redo, no *Recently deleted*, no ＋ menu, no vault filter
and no sync chips.

## Mail: what the sender's clock does not reach (2026-11-23)

- **Emails imported before 0.63.1** have no sender's clock in their heading, so the assistant reads
  their bare times as written (on the app's clock). Only emails read from 0.63.1 on carry it.
- **A meeting already set by hand** may be proposed moving if a new email in its thread restates it
  in the sender's time while the heading lacks the sender's clock; rejecting the proposal is
  remembered.

## Home: what it does not do yet (2026-11-23; the grid, the evening)

Home is a glance, a journal and cards (`decisions.md`, 2026-11-23; `unifying-home-research-2026-11-22.md`
§12). Not built:
- **A "worth a look" slot** the app fills by itself (overdue tasks, a meal not logged): only what is
  generated or pinned is shown.
- **Naming a card.** The `card:` line keeps a label, but Edit Home has no field for it; a label
  written into the Home note by hand is shown.
- **Figures from tracked values** (kilocalories today, weight over a month): a figure counts the
  notes a section made per day, from `section_summary`'s `recent`.
- **Boards other than Tasks.** `board:<section>` reads any section's notes by status, but only
  Tasks has statuses, so only the Tasks board is offered.
- **Open**: the pages and notes open right now, on the rail and as a card. Home cannot see
  formicaria's other tabs.
- **A reading list** with read and unread: Web shows the pages kept, with no state for reading.
- **Photo and voice** in the phone's capture box: it takes a line of text or a web address.
- **What the day collected** is shown for today only: for an earlier day the Journal shows its entry.
- **The grid on a touch screen**: the edges are not draggable on a narrow screen (every card is the
  full width there); the height is set from the card's ⋯.
- **The layout guard checks the screens the checks visit**: Home, Edit Home, the journal, the Journal
  page and Tasks (laptop and phone width), and Home with the keyboard up on the phone. Other screens
  are not guarded yet; they are added as each is changed.
- **Moving a card** is by dragging its title with a mouse; there is no keyboard move but Edit Home's
  arrows.
- **A theme written by hand is not measured**: `themes.contrast.test.ts` checks the built-in themes
  and the starters only.

## On a computer: what U1 brought back, and what it did not (2026-11-22)

- **Fixed in U1** (`ui-audit-2026-11-22.md`): search on every feature page; Ctrl+K and **/**
  (taken from Firefox's web search and find bar); Undo after a delete on the tab in front, and in the
  same tab after Back; Ctrl+Z; *Recently deleted* in the chooser; Escape closing a note's Options;
  tab titles; post previews (a fade mask had hidden their text). Each is a check in `usability-check`
  (*someone in their first hour*).
- **Still open:** redo (Ctrl+Shift+Z) across tabs; the undo of anything but a delete lives only in
  the tab where it was done. The excerpt keeps `**bold**` and `[[links]]` as typed (`dto.rs`
  `excerpt_of`).

## The release checks can fail on noise (2026-11-21)

- **Mozilla's server timing out** stopped `browser-check` twice on 2026-11-22: every run set
  formicaria's browser up from nothing, downloading Firefox each time. The checks now keep the archive
  (`FM_BROWSER_CACHE`, `~/.cache/formicaria-browser-check/firefox-archives`), and the server checks
  it against Mozilla's signed sums exactly as it checks a download (`browser_kit.rs`). The small
  checksum files are still fetched each run.

- **`browser-check`'s memory budget (+10 %)** failed twice on one day with formicaria's browser steady
  (783–842 MB) and the unmodified reference swinging (717–785 MB): three runs each are too few. A rerun
  passed both times. Worth more runs, or the minimum of several, as `decisions.md` already rules for
  timings.
- **Its "toolbar is bare" check** failed once with the kit unchanged and passed on the rerun: the
  stylesheet may not be applied yet when it looks.
- **`usability-check`'s browser setup** has twice come back *not installed* with no error. The second
  time the server stayed up, and `server.log` holds only its two start lines, so the setup ended
  quietly. A rerun passed (134 of 134). **The cause is not known.** It is not a race on `busy`, which
  `start_setup` sets before its thread starts, and not a failed request, since `post` raises. So the
  server answered *not busy, not installed, no error*: `setup()` may return `Ok` without installing.
  The check now prints the whole status, phase included, so the next time can be read.

## Unused attachments, and Save media's queue across restarts (2026-11-21)

`storage.rs` (`storage_unused` / `_remove` / `_restore`), `mediaRun.ts` (`saveEach`, `resumeQueue`).

- **The Deleted list counts 30 days of history.** A note deleted longer ago no longer keeps its files,
  though *Restore from history* could still bring the note back; its files would then be gone after
  their 30 held days, and the snapshot is the way back.
- **Thumbnails (`derived/`) of a removed file stay** until the vault rebuilds them; they are small.
- **A track is kept in the queue until it ends.** Killed just after it was filed but before it was
  taken off, it is checked against the library by its page (`source`) and not saved again — a track
  without a page (not from a Bandcamp page) could then be saved twice.
- **The queue resumes only while formicaria is open.** A phone that never reopens the app keeps the
  rest waiting; nothing runs in the background without the page.

## Music from notes, and sound and video kept out of git (2026-11-21)

`decisions.md` 2026-11-21 (later). `music_notes` / `songs_from_note` (`dispatch.rs`, `music.rs`),
`fm_core::blob::{media_kind, travels}`.

- **A note's audio is added to a playlist per note, from Music**, not per track from inside the note:
  once added, its tracks are songs, each with its own ⋯.
- **Kind is read off a file's first 16 bytes.** A WebM holding only sound counts as video (both stay
  out of git by default, so it only matters with exactly one of the two switches on). A format not in
  the list counts as neither and follows the size limit like a photo.
- **`music_notes` reads every note's body** on each Music load (one pass, like `music::library`), and
  opens the first bytes of each embedded file. Not measured by `tests/perf.rs` yet.
- **A song's file stays on the device it was saved on** unless the vault lets sound travel in git;
  the other device lists the song and says its file is not here. Restic keeps it (a backup, not a
  sync).
- **Not tried on a phone**: *In your notes* and *Into the note* making a song are tested in Rust and
  jsdom (`tests/media_into_note.rs`, `App.music.test.ts`), not yet in `phone-media-check`.

## Save media: players yt-dlp reads only at another address (2026-11-20)

`ui/src/lib/web/media.ts`'s `PLAYERS`: each player's address is mapped to the one yt-dlp's own
patterns accept (checked against 2026.10.26's extractors as text): TikTok `embed/v2/<id>` →
`embed/<id>`, Apple Podcasts `embed.` → `podcasts.apple.com`, Bandcamp's `EmbeddedPlayer` → the
track's or album's page. Spotify is not listed (yt-dlp refuses it).

- **On a Bandcamp page the tracks are saved from their stream** (`bandcampTracks`: the page's
  `data-tralbum`, MP3 128 kbps, the title, artist, album and page passed to yt-dlp as literal
  metadata, `fm_app::media::meta_args`): Bandcamp answered the phone's yt-dlp with a *Client
  Challenge* that only impersonation (`curl_cffi`, not in the phone's yt-dlp) passes. No cover is
  embedded (the stream carries none). Checked end to end in the emulator (`phone-media-check`'s
  Bandcamp case); a Bandcamp player on another site still goes to yt-dlp's Bandcamp reader, which
  may refuse the phone in the same way.
- **A Bandcamp player on another site is offered only when its page is on that page**: the
  embed code's link inside the frame, or the page's `og:url`. A site that strips the link leaves the
  player out; reading the player page's `linkback` would need a request the computer has no route
  for (`web_resource` is the phone's).
- **An artist's own domain** (a Bandcamp page not under `bandcamp.com`) is offered as the page
  itself, which yt-dlp may not read.
- **When yt-dlp changes its patterns, this table can go stale**: nothing checks it against a newer
  yt-dlp.

## Not yet tried on a phone (2026-11-17, the media and privacy plan)

Built, compiled, and tested on the app's side; **not run on a device**, none being attached:
- **The tracker block's VPN**: **run on the emulator since 2026-11-19** (`phone-media-check`: a
  tracker's lookup refused, an ordinary one answered by DNS over HTTPS, off restoring all). Not yet
  seen: the per-app counts with a real app (the check asks from the shell), IPv6-only networks, and a
  phone's own Private DNS warning.
- **The media service** (`PlaybackService.kt`, Media3 1.6.1): the lock screen, notification and
  headset keys, and the app mirroring them.
- **Save media inside the app** (`MediaRun.kt`, youtubedl-android 0.18.1): the first unpacking of
  Python, the update, a real download; a video's two streams joined by `MediaMuxer`; MP3 and tags
  by `fm-audio` on the device (tested on the computer only).
- **Blocking in page views**: **run on the emulator since 2026-11-19** (`phone-media-check`: the lists
  read 6–16 s after a first start; five known trackers and ads added to `example.com` refused, one
  answered by uBlock Origin's stand-in; Wikipedia's own analytics refused; links cleaned, a Google
  redirect skipped; 134–153 MB with every list). Not yet seen: the scriptlets and the fingerprinting
  defence on a site that uses them, and a real phone's memory. **Trap for a test:** a page's content
  security policy refuses other sites' scripts before any request is made (Wikipedia's does), so
  trackers added to such a page never reach the blocker; add them to a page without one.
