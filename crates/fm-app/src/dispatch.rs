//! **The one command surface.** Every command the app can perform, dispatched by name over
//! the open vaults — with the lock discipline that makes it safe from more than one thread.
//!
//! This is the door, and there is deliberately only one of it. Before this module the
//! `match` below lived in `fm-serve`'s `api()`, which made HTTP the *only* way to reach a
//! command: a second frontend could not call [`dispatch`], only re-implement it. `fm-cli`
//! already demonstrates the cost of that — it re-implements the same flows against `fm-core`
//! rather than calling [`crate::commands`], so the surface has forked once already. A third
//! fork was the price of the next frontend, and every one of them would have had to
//! independently rediscover the lock discipline documented on [`Vaults`].
//!
//! So a transport now owns **only** its framing: parse a request into `(cmd, args, body)`,
//! call [`dispatch`], turn [`Output`] back into whatever it speaks. `fm-serve` is that shell
//! for HTTP. Nothing about this module is HTTP-shaped — no URLs, no percent-decoding, no
//! status codes — which is the test of whether the extraction was real.
//!
//! The single genuinely platform-bound arm, `open_external`, is a seam rather than a fork:
//! see [`Host`].

use crate::commands;
use crate::scope::Scope;
use crate::vaults::{self, VaultConfig};
use fm_core::{backup, git, vcs, ColdStart, MultiStore, Reindex, Scoped, Store};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

/// The open vaults and the list describing them, **behind one lock**.
///
/// One and not two, for a reason that is already latent in [`dispatch`]: its arms take these
/// in *opposite orders* — `commit`/`push` lock the store and then resolve the vault, while
/// `ingest` resolves the vault and then locks the store. Two mutexes would make that a
/// textbook AB/BA deadlock. One deletes the question, and closes the window where the list
/// holds a vault the store doesn't.
pub struct Vaults {
    /// **Every** vault, unconditionally. Reached through [`Vaults::store`], which narrows it to
    /// what the caller is an audience for; the field is private and named `all` so that reaching
    /// past that narrowing has to be deliberate and reads as such at the call site.
    all: MultiStore,
    /// Every vault, in configured order. **The first is the default**: a note that names
    /// no vault (every fresh capture) lands there, so it should be the personal one. A
    /// single-vault install is just a list of one, which is why nothing below has a
    /// "multi" special case. **Empty is the first run**, not an error.
    ///
    /// Parallel to `store`: [`Vaults::add`] is the only thing that grows either, and it
    /// pushes both.
    list: Vec<VaultConfig>,
}

/// Everything [`dispatch`] needs that outlives one command: the vaults, and the two facts
/// about the vault list *file* that `check_path`/`create_vault` answer with.
///
/// The lock lives **inside** here rather than around the whole thing on purpose. Taking a
/// `&mut Vaults` would read as the simpler signature, but it would hold the lock for the
/// entire command — and **several arms exist precisely to *drop* it before doing slow I/O**
/// (`asset_status`, `resolve_asset`, `open_external`, `backup`, `backup_status`,
/// `ingest_unlocked`, `activity`, and more). Deliberately not a count: this sentence said
/// "five arms" and named five, `activity` turned out to be a sixth that did **not** drop the
/// lock, and the confident tally is part of why nobody looked — a list that names five reads as
/// exhaustive. See `known-issues.md`'s trap, *a count in a comment is a claim, and it rots*.
/// `backup_status` is the sharpest: it shells out to `git ls-remote` per vault, and holding
/// the lock across that network round trip would stall every `ping` behind it. So each
/// arm still takes the lock for exactly as long as it needs it, exactly as it did when this
/// lived in the server.
///
/// One mutex, and it is exclusive — there is no reader/writer split here, so "holds the
/// lock" always means "nothing else may touch a vault meanwhile", read or write.
pub struct App {
    vaults: Mutex<Vaults>,
    /// The vault list file we would write, or `None` when this machine has no config dir
    /// at all — in which case a vault cannot be persisted and `create_vault` says so
    /// *before* it creates any directories.
    config: Option<PathBuf>,
    /// Whether we understood the vault list on disk. False means never write it:
    /// overwriting a hand-edited file we could not parse is the loss `vaults::load`'s
    /// malformed-JSON warning exists to shout about.
    config_writable: bool,
    /// **How many times the vaults have moved, ever.** Monotonic, per-process, and the thing
    /// `ping` compares a client's `since` against.
    ///
    /// It exists because the old answer — "did this reindex find drift?" — is a fact that can
    /// only be told **once**. A reindex writes the fresh mtimes back, so the first client to
    /// ask consumes the news and every other client is told "nothing changed", forever. With
    /// one browser tab that was invisible; with a tab and a tablet it is the common case.
    ///
    /// It also closes a hole the drift check never covered at all. `FileStore::put` indexes
    /// the file it just wrote, mtime included (`file.rs::index_object`), so after a save
    /// through `dispatch` the index and the disk **agree** — an incremental reindex finds
    /// nothing, and a note written by one client was therefore invisible to every other
    /// client rather than merely late. The poll only ever saw *out-of-band* edits (a `git
    /// pull`, the merge driver, Vim), which was sufficient for exactly as long as there was
    /// only ever one client.
    ///
    /// So it is bumped from both sides: by a reindex that found drift, and by any command
    /// that is not on [`READ_ONLY`]. Not a lock, because it is only ever read and incremented
    /// — a client that misses one increment sees the next.
    generation: AtomicU64,
    /// **Wakes whoever waits for the next change** (`wait_changed`, the server's change stream):
    /// notified on every [`App::bump`], so an open tab hears of a change at once instead of asking
    /// every few seconds (`decisions.md` 2026-11-17, *one server, many views*).
    changed: (Mutex<()>, std::sync::Condvar),
    /// Wakes the waiters without a change (`nudge`): the server has something else to tell them.
    nudged: AtomicU64,
    /// **The app's clock** (2026-10-24, *one app clock*) — the same handle the stores read and write
    /// on, so a choice made in Settings applies to every vault at once.
    clock: fm_core::zone::Clock,
    /// **The history lock** (2026-10-18, `decisions.md#seams`). Held for the whole of every command
    /// that may write a vault's `.git`, so those still run one at a time exactly as before. What it
    /// buys is that `push`, and `pull` while it fetches, can let go of `vaults` during the network:
    /// opening a note, every view, the poll and the pictures no longer wait for a backup to cross
    /// the network — the phone's stall-then-jump. Always taken **before** `vaults`, at the top of
    /// [`dispatch_as`], so the order cannot be got wrong inside an arm. See [`takes_history`].
    history: Mutex<()>,
}

/// What a transport must supply that the command library cannot: the one operation whose
/// implementation is a property of the *platform*, not of the vault.
///
/// Exactly one command needs this — `open_external`, which hands a blob to whatever the OS
/// thinks owns it. On a desktop that is `xdg-open`/`open`/`start`; the same call has no
/// meaning inside an Android app, which routes it through a content provider instead. A
/// `#[cfg(target_os)]` ladder in here would compile a wrong answer for every platform not
/// yet listed; a trait makes the shell say what it can actually do, and makes the arm
/// testable with a fake.
pub trait Host {
    /// Hand a file to whatever this platform thinks owns it.
    fn open_external(&self, path: &Path) -> Result<(), String>;
}

/// What a command answered with, and *what kind of thing it is* — so a transport can frame
/// the reply without a table of command names. (The server used to special-case the string
/// `"resolve_asset"` when choosing a Content-Type; that is the command surface leaking into
/// the transport, and it would have leaked into the next one too.)
pub enum Output {
    /// A JSON document. Empty for the several commands that answer with no content —
    /// `set_property`, `update_body`, `delete`, `open_external`, `backup`, `set_git_remote`,
    /// `uncopy_note` — which report success by not failing.
    Json(Vec<u8>),
    /// Raw bytes with no structure of their own: blob content, for the transport to frame
    /// however it frames binary.
    Bytes(Vec<u8>),
}

impl Output {
    /// The bytes, whatever kind they were.
    pub fn into_bytes(self) -> Vec<u8> {
        match self {
            Output::Json(b) | Output::Bytes(b) => b,
        }
    }
}

/// **`App` must stay shareable across threads, and this is the only place CI can check it.**
///
/// Every transport already relies on it — `fm-serve` is thread-per-connection, and the mobile
/// shell's commands are `#[tauri::command(async)]`, so `tauri`'s `.manage(Arc<App>)` and its
/// spawned futures both require `Send + Sync + 'static`. But the mobile crate is excluded from
/// the workspace, so if a field here were swapped for something thread-hostile (an `Rc`, a
/// `RefCell`, a raw pointer) `pixi run ci` would stay green and the breakage would appear only in
/// an Android build nobody runs on the change that caused it.
///
/// A `const` assertion costs nothing at runtime and fails at compile time, in `cargo test
/// --workspace`, naming exactly what broke.
const _: () = {
    const fn assert_shareable<T: Send + Sync + 'static>() {}
    assert_shareable::<App>();
};

impl App {
    /// Open every configured vault and build the surface over them.
    ///
    /// Returns the notes that could not be read alongside it. A vault opens even when a
    /// note is unreadable — a conflicted merge is the usual cause, and refusing to start
    /// would take away the very app you need to fix it — but those notes are then absent
    /// from every view, so the caller **must** say which ones. Silently serving an
    /// incomplete vault is the one outcome worse than not starting at all, which is why
    /// this hands them back rather than logging them somewhere a frontend cannot see.
    pub fn load() -> Result<(Self, Vec<String>), String> {
        Self::load_with(ColdStart::Rebuild)
    }

    /// [`App::load`], with the shell's claim about how much of the index it can trust.
    ///
    /// **Only a shell can answer this**, which is why it is a parameter and not a `cfg!` in
    /// `fm-core`. See [`ColdStart`]: trusting the persisted index is safe exactly where no tool
    /// can rewrite a note file while preserving its mtime. The Android shell knows it is on a
    /// platform with no shell, no restic and no `rsync`; `fm-serve` knows the opposite. Neither
    /// fact belongs to the store, and a `#[cfg(target_os)]` inside the library would compile a
    /// wrong answer for every platform not yet listed — the same reasoning that made
    /// `open_external` a trait rather than a ladder.
    pub fn load_with(cold: ColdStart) -> Result<(Self, Vec<String>), String> {
        let vaults::VaultList { vaults, path: config, writable: config_writable } = vaults::load();
        // **A `vault.json` a text merge left markers in is settled first**, before anything reads it:
        // it does not parse, and a descriptor that does not parse keeps its vault from opening. Both
        // versions are between the markers, so the answer is the key-by-key merge a pull now makes
        // (`decisions.md` 2026-10-23, *`vault.json` is merged key by key*). Recorded below, like the
        // removal after it, so the next commit carries it.
        let settled: Vec<&vaults::VaultConfig> = vaults
            .iter()
            .filter(|cfg| match fm_core::descriptor::Descriptor::settle_conflicted(&cfg.path) {
                Ok(done) => done,
                Err(e) => {
                    eprintln!(
                        "note: '{}': vault.json has conflict markers, kept as is: {e}",
                        cfg.name
                    );
                    false
                }
            })
            .collect();
        // **0.15.0's start-up stamp comes out** (`decisions.md` 2026-10-23, *the vault's clock is read
        // from its first commit*): it wrote the opening device's zone into `vault.json`, which on a
        // device in another zone was the wrong clock. Removed before the stores open, and recorded below so
        // the next commit carries the removal.
        let stripped: Vec<&vaults::VaultConfig> = vaults
            .iter()
            .filter(|cfg| {
                fm_core::descriptor::Descriptor::strip_legacy_time_zone(&cfg.path).unwrap_or(false)
            })
            .collect();
        let mut store = MultiStore::open_with(
            &vaults.iter().map(|v| (v.name.clone(), v.path.clone())).collect::<Vec<_>>(),
            cold,
        )
        .map_err(|e| format!("open vaults: {e}"))?;
        // **The app's clock, before anything is written** (2026-10-24): every migration below reads
        // and writes times on it.
        store.set_clock(crate::clock::load());
        // **Rebuild the write-record from the filesystem, once, here.**
        //
        // `commit_all` stages what this app remembers writing, and that memory dies with the process.
        // Android kills backgrounded apps constantly, so almost every relaunch orphaned the previous
        // run's notes — permanently unstageable, and silent until the count was surfaced (147 of them
        // on a user's phone, 2026-07-31). Open is exactly where the memory was lost, so it is where
        // it is rebuilt: the next ordinary commit then records them, with no user action and no new
        // staging semantics.
        //
        // **Only at open, never on a timer**, so the deliberate property that a note being edited by
        // hand is not swept mid-sentence still holds for the whole session. And only paths that are
        // ours *by construction* — see `outstanding`.
        for cfg in &settled {
            store.seed_written(&cfg.name, vec![cfg.path.join("vault.json")]);
            eprintln!(
                "note: '{}': vault.json had conflict markers; both versions merged",
                cfg.name
            );
        }
        for cfg in &stripped {
            store.seed_written(&cfg.name, vec![cfg.path.join("vault.json")]);
            eprintln!("note: '{}': the time zone 0.15.0 wrote at start is removed", cfg.name);
        }
        // **Each vault's clock, when its `vault.json` states none: its first commit's offset.**
        // Every clone has that commit and it never changes, so every device reads the
        // same clock with nothing written; the store converts each timed note onto this device's.
        for cfg in &vaults {
            if let Some(z) = fm_core::vcs::founding_offset(&cfg.path)
                .ok()
                .flatten()
                .and_then(fm_core::zone::Zone::fixed)
            {
                store.default_clock(&cfg.name, z);
            }
        }
        for cfg in &vaults {
            let (adopted, blank) = outstanding(&cfg.path);
            // **A blank note git never saw is removed, not adopted** (2026-10-27, *a blank note is
            // not kept*). A note opened and left as it came — on a phone, where Back ends the
            // process, there is no close to discard it on. It holds nothing (`Object::is_blank`)
            // and no other device has it, so removing it loses nothing; at open, no editor has it.
            for path in &blank {
                let id = path.file_stem().and_then(|s| s.to_str()).and_then(|s| s.parse().ok());
                if let Some(id) = id {
                    if let Err(e) = Store::delete(&mut store, id) {
                        eprintln!("note: '{}': a blank note was not removed: {e}", cfg.name);
                    }
                }
            }
            if !blank.is_empty() {
                eprintln!("note: removed {} blank note(s) in '{}'", blank.len(), cfg.name);
            }
            if !adopted.is_empty() {
                let n = store.seed_written(&cfg.name, adopted);
                // Said out loud: a startup that quietly adopts files is the kind of thing nobody can
                // account for later. The UI states it too, from `unrecorded`.
                eprintln!(
                    "note: adopting {n} unrecorded note(s) in '{}' for the next commit",
                    cfg.name
                );
            }
        }
        // **Sweep abandoned chunked uploads, here, for the same reason as the block above.**
        //
        // A process killed mid-upload leaves a session directory behind (`fm_core::chunked`), and
        // on a phone that is not an edge case — Android kills backgrounded apps whenever it
        // likes, which is precisely why the write-record above has to be rebuilt at all. Open is
        // the one moment nothing is in flight, so it is where the leftovers go.
        //
        // Age-based, never "delete everything": two uploads can be live across a restart on a
        // device with a paired tablet, and collecting one of those would turn a survivable
        // interruption into a failed upload. Best-effort — a session that will not delete is disk
        // to reclaim, not a reason to refuse to start.
        for cfg in &vaults {
            let swept = fm_core::chunked::sweep(&cfg.path);
            if swept > 0 {
                eprintln!("note: swept {swept} abandoned upload(s) in '{}'", cfg.name);
            }
            // Removed attachments that have waited their 30 days (`storage.rs`) go for good.
            let gone = crate::storage::purge(&cfg.path);
            if gone > 0 {
                eprintln!("note: {gone} removed attachment(s) in '{}' went for good", cfg.name);
            }
        }
        // **A shelf is a `shelf:` tag** (`shelf::migrate`, 2026-10-24): a note still carrying the
        // old property is rewritten first, so the tutorials' check below sees today's form.
        match crate::shelf::migrate(&mut store) {
            Ok(0) => {}
            Ok(n) => eprintln!("note: moved {n} note(s) from the shelf property to a shelf: tag"),
            Err(e) => eprintln!("note: the shelf property was not rewritten: {e}"),
        }
        // **Everyone has the tutorials** (`tutorials::give`, 2026-10-20): the missing ones, never
        // one deleted, into the first notebook. Best effort: a start never fails over them.
        match crate::tutorials::give(&mut store, &vaults) {
            Ok(given) if !given.is_empty() => {
                eprintln!("note: added {} tutorial(s) to '{}'", given.len(), vaults[0].name)
            }
            Ok(_) => {}
            Err(e) => eprintln!("note: the tutorials were not added: {e}"),
        }
        // **Past proposals say how they ended** (`commands::settle_proposals`, 2026-10-24).
        match crate::commands::settle_proposals(&mut store, &vaults) {
            Ok(0) => {}
            Ok(n) => eprintln!("note: recorded how {n} past proposal(s) ended"),
            Err(e) => eprintln!("note: past proposals were not settled: {e}"),
        }
        // **A copy nobody changed is brought up to date** (`tutorials::update`, 2026-10-24).
        match crate::tutorials::update(&mut store) {
            Ok(up) if !up.is_empty() => {
                eprintln!("note: brought {} tutorial(s) up to date", up.len())
            }
            Ok(_) => {}
            Err(e) => eprintln!("note: the tutorials were not brought up to date: {e}"),
        }
        // Flattened to strings here on purpose: this is the startup log line, which wants
        // one readable sentence per note. The structured form is what rides the heartbeat.
        let skipped = store
            .skipped()
            .iter()
            .map(|s| format!("{}: {}: {}", s.vault, s.name, s.reason))
            .collect();
        Ok((Self::new(store, vaults, config, config_writable), skipped))
    }

    /// The pieces, already assembled — for tests, and for a shell that sources its vault
    /// list from somewhere other than this machine's config file.
    pub fn new(
        store: MultiStore,
        list: Vec<VaultConfig>,
        config: Option<PathBuf>,
        config_writable: bool,
    ) -> Self {
        let clock = store.clock();
        App {
            vaults: Mutex::new(Vaults { all: store, list }),
            history: Mutex::new(()),
            config,
            config_writable,
            generation: AtomicU64::new(0),
            changed: (Mutex::new(()), std::sync::Condvar::new()),
            nudged: AtomicU64::new(0),
            clock,
        }
    }

    /// The app's clock — what the store, the readers, the UI and the assistant all read.
    pub fn clock(&self) -> &fm_core::zone::Clock {
        &self.clock
    }

    /// Record that the vaults moved, and return the new generation.
    fn bump(&self) -> u64 {
        let g = self.generation.fetch_add(1, Ordering::Relaxed) + 1;
        let _held = self.changed.0.lock().unwrap_or_else(|p| p.into_inner());
        self.changed.1.notify_all();
        g
    }

    /// How many times the vaults have moved so far.
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Relaxed)
    }

    /// Wake whoever waits for a change, though nothing changed: the server has something to say to
    /// every open tab (ask them to save what is typed, before an update or a restart).
    pub fn nudge(&self) {
        self.nudged.fetch_add(1, Ordering::SeqCst);
        let _held = self.changed.0.lock().unwrap_or_else(|p| p.into_inner());
        self.changed.1.notify_all();
    }

    /// **Wait until the vaults move past `since`**, or `timeout` passes, or a [`App::nudge`]; answers
    /// the generation then. What the server's change stream holds each open tab on: a parked thread.
    pub fn wait_changed(&self, since: u64, timeout: std::time::Duration) -> u64 {
        self.wait_changed_or_nudged(since, self.nudges(), timeout)
    }

    /// How many [`App::nudge`]s there have been: the mark a waiter takes **before** it tells its
    /// client anything, so a nudge landing between that and the wait is not lost.
    pub fn nudges(&self) -> u64 {
        self.nudged.load(Ordering::SeqCst)
    }

    /// [`App::wait_changed`], ending too as soon as the nudges are past `nudged` — taken by the
    /// caller, not here. Taken on entry, a nudge between the caller's last word to its client and
    /// the wait was missed and the client heard it only at the timeout (2026-11-20: an update's
    /// *save first* reaching an open tab 25 s late, after the update had stopped waiting).
    pub fn wait_changed_or_nudged(
        &self,
        since: u64,
        nudged: u64,
        timeout: std::time::Duration,
    ) -> u64 {
        let deadline = std::time::Instant::now() + timeout;
        let mut held = self.changed.0.lock().unwrap_or_else(|p| p.into_inner());
        loop {
            let now = self.generation();
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            if now > since || left.is_zero() || self.nudges() != nudged {
                return now;
            }
            held = match self.changed.1.wait_timeout(held, left) {
                Ok((h, _)) => h,
                Err(p) => p.into_inner().0,
            };
        }
    }

    /// An owned snapshot of the configured vaults — what a shell prints at startup.
    /// **Every vault's playlists and collections as `.m3u8`** (`media::export_lists`, 2026-11-17).
    /// What the server runs after the notes change; a vault that cannot be written is skipped.
    pub fn export_playlists(&self) {
        let Ok(configs) = self.configs() else { return };
        for cfg in configs {
            if let Ok(mut g) = self.lock() {
                let _ = crate::media::export_lists(&g.store(&Scope::All), &cfg.path, &cfg.name);
            }
        }
    }

    pub fn configs(&self) -> Result<Vec<VaultConfig>, String> {
        Ok(self.lock()?.configs())
    }

    /// **A phone's usage diary, carried with the notes** (`diary.rs`, 2026-11-20): its new lines
    /// written into the first vault (`.formicaria/usage/`) and enrolled in the store's write list, so
    /// the next commit and sync take them to the person's computer. Nothing when the diary is off or
    /// has nothing new.
    pub fn diary_to_vault(&self) {
        let Some(d) = crate::diary::get().filter(|d| d.is_on()) else { return };
        let Ok(mut g) = self.lock() else { return };
        let Some(cfg) = g.configs().into_iter().next() else { return };
        if let Some(path) = d.export_to(&cfg.path) {
            g.all.seed_written(&cfg.name, vec![path]);
        }
    }

    /// The vault guard, **recovering from a poisoned mutex rather than propagating it**.
    ///
    /// A `PoisonError` means some earlier call panicked while holding this guard. Propagating it
    /// bricked the whole process: every command afterwards answered with the `Display` of a
    /// `PoisonError`, which is not a sentence anyone can act on, and there is no path back except
    /// restarting the app. That is not hypothetical — `paper.rs` records one multi-byte character
    /// in one PDF doing exactly this. The agent thread and the webview both dispatch, so a panic
    /// in either used to poison both.
    ///
    /// **Is the poisoning load-bearing? No, and the argument is worth keeping.** Poisoning guards
    /// against reading torn state, and there is one torn state to worry about: `Vaults::add` pushes
    /// to `all` and `list` in turn, and its own doc says that is "so `store` and `list` cannot
    /// disagree". But both halves are *reconstructions of on-disk truth* — `list` mirrors
    /// `vaults.json`, which `import_into_new_vault` deliberately writes **before** memory ("JSON
    /// before memory, so a failed write never leaves a vault that vanishes on restart"), and `all`
    /// is an index over files that `reindex` rebuilds. So the worst case here is a transient
    /// in-memory disagreement that a restart fixes, weighed against a process that answers nothing
    /// until it is restarted anyway.
    ///
    /// **Recovery must be loud, or a panic becomes invisible** — which would be a worse bug than
    /// the one this fixes. Logged once per recovery, not once per call.
    fn lock(&self) -> Result<MutexGuard<'_, Vaults>, String> {
        match self.vaults.lock() {
            Ok(g) => Ok(g),
            Err(poisoned) => {
                eprintln!(
                    "warning: recovering the vault lock after an earlier panic — some command \
                     failed part-way through. Your notes are files and are not at risk, but if \
                     anything looks wrong, restart the app."
                );
                Ok(poisoned.into_inner())
            }
        }
    }

    /// Panic while holding the vault guard, so a test can prove recovery works.
    ///
    /// `catch_unwind` keeps the panic inside this call — the point is to leave the mutex poisoned,
    /// not to fail the test that arms it.
    #[cfg(test)]
    pub(crate) fn poison_for_test(&self) {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _g = self.vaults.lock().expect("not yet poisoned");
            panic!("deliberately poisoning the vault mutex");
        }));
    }
}

/// Perform one command.
///
/// `args` carries the named arguments (the transport's job to assemble — from a JSON body,
/// a query string, an IPC payload, whatever it speaks). `body` is the raw request payload,
/// which only `ingest` reads: there the bytes *are* the file, so they cannot also be the
/// arguments, which is why `ingest`'s name and vault arrive out-of-band.
///
/// An unknown command is an `Err`, not a panic — a transport must be able to answer a
/// malformed request without taking the process down.
///
/// Every command that is not in [`READ_ONLY`] bumps [`App::generation`] when it succeeds, so
/// that other clients learn the vaults moved. That is done here, once, rather than in each
/// arm: fifty-odd arms each remembering to call a function is fifty-odd chances to forget, and
/// the one that forgets fails *silently* — a note saved on the tablet that simply never appears
/// on the desktop.
/// The machine's own caller — every vault, as it has always been. `fm-cli`, the phone, the study
/// agent and anything on loopback come through here and are unchanged by the existence of scopes.
pub fn dispatch(
    cmd: &str,
    args: &Value,
    body: &[u8],
    app: &App,
    host: &dyn Host,
) -> Result<Output, String> {
    dispatch_as(cmd, args, body, app, host, &Scope::All)
}

/// The same, for a caller entitled to only some of the audiences — a paired device.
///
/// A separate entry point rather than an extra parameter on [`dispatch`], because the
/// unrestricted case is the overwhelmingly common one and every existing shell already spells
/// it: making them all pass `Scope::All` would be fifty edits that say nothing, and a default
/// argument nobody reads is how the wrong one gets passed.
pub fn dispatch_as(
    cmd: &str,
    args: &Value,
    body: &[u8],
    app: &App,
    host: &dyn Host,
    scope: &Scope,
) -> Result<Output, String> {
    // Before anything else, so it is always taken ahead of `vaults`. Recovered like `vaults`: what
    // it guards is git's own state on disk, which a panicked command leaves no worse for this.
    let _history =
        takes_history(cmd).then(|| app.history.lock().unwrap_or_else(|p| p.into_inner()));
    let began = std::time::Instant::now();
    let out = dispatch_inner(cmd, args, body, app, host, scope);
    // **The usage diary** (`diary.rs`): every command counted by its name and timed, on every
    // device and every transport, since all of them come through here. Not an unknown name (it
    // could be anything), and not the pages' own notes to the diary.
    if let Some(d) = crate::diary::get() {
        let unknown = matches!(&out, Err(e) if e.starts_with("unknown command"));
        if !unknown && cmd != "diary_note" {
            d.command(cmd, began.elapsed(), out.is_ok());
        }
    }
    // **Only on success**, so a rejected write (a stale `base`, an unknown vault) does not
    // send every other client off to re-query for a change that never landed.
    if out.is_ok() && !READ_ONLY.contains(&cmd) {
        app.bump();
    }
    out
}

/// The repository name behind a vault's remote, if it has one: `…/formicarium-vault.git` →
/// `formicarium-vault`. `None` when there is no remote, or nothing usable in the URL.
///
/// A local `git config` read — no network — so the vault list can carry it without touching the
/// `git ls-remote` path that makes `backup_status` the slow call.
fn remote_label(path: &std::path::Path) -> Option<String> {
    let url = vcs::remote(path).ok().flatten()?;
    let last = url.trim_end_matches('/').rsplit(['/', ':']).next()?;
    let name = last.strip_suffix(".git").unwrap_or(last).trim();
    (!name.is_empty()).then(|| name.to_string())
}

/// One plain sentence per conflict kind — what the two sides actually did.
///
/// Product wording, so it lives here at the command surface rather than in `fm-core`: the core knows
/// git's seven codes and nothing about explaining them to someone holding a phone.
fn describe_conflict(kind: git::ConflictKind) -> String {
    use git::ConflictKind::*;
    match kind {
        BothModified => "Both sides edited this note; both versions are marked in the text.",
        BothAdded => "Both sides created a different note here; both versions are marked in the text.",
        DeletedByUs => "Deleted here, edited on the other device. There is nothing to merge \u{2014} pick a side.",
        DeletedByThem => "Edited here, deleted on the other device. There is nothing to merge \u{2014} pick a side.",
        BothDeleted => "Deleted on both sides, differently. There is nothing to keep.",
        AddedByUs => "Created here, and the other side does not have it.",
        AddedByThem => "Created on the other device, and this side does not have it.",
    }
    .to_string()
}

/// When the note says it was created, from its own frontmatter — the stamp shown beside an
/// unrecorded note, so "written 7 days ago and never committed" is legible at a glance.
fn created_of(full: &std::path::Path) -> Option<String> {
    let text = std::fs::read_to_string(full).ok()?;
    let obj = fm_core::frontmatter::from_file(&text).ok()?;
    Some(crate::dto::stamp(obj.created))
}

/// Which code path wrote this note, from the markers the note itself carries.
///
/// Reuses `thread::is_message`/`is_proposal` — the same predicates the query layer filters the planning
/// views with — so this cannot drift from what the rest of the app means by "a message". A title says
/// what a note *is about*; this says **who made it**, which is the question when 142 of them appear in
/// one minute.
fn role_of(full: &std::path::Path) -> String {
    let Ok(text) = std::fs::read_to_string(full) else {
        return "deleted".into();
    };
    match fm_core::frontmatter::from_file(&text) {
        Ok(o) if crate::thread::is_proposal(&o) => "proposal".into(),
        Ok(o) if crate::thread::is_message(&o) => "message".into(),
        Ok(_) => "note".into(),
        Err(_) => "unreadable".into(),
    }
}

/// A note's body, normalised, as the key for counting duplicates. The *body* and not the whole file:
/// two copies of one message differ in `id` and `created`, so hashing the file would report every
/// duplicate as unique — which is exactly the mistake that would hide the finding.
fn body_key(full: &std::path::Path) -> Option<String> {
    let text = std::fs::read_to_string(full).ok()?;
    let obj = fm_core::frontmatter::from_file(&text).ok()?;
    let body = obj.body.trim();
    (!body.is_empty()).then(|| fm_core::blob::sha256_hex(body.as_bytes()))
}

/// Notes git does not have that this app may safely claim as its own writes (the first list), and
/// beside them the **blank notes git has never seen** (the second) — from one `git status`. A blank
/// note is not adopted: it is never recorded (2026-10-27, *a blank note is not kept*), and at open
/// it is removed.
///
/// **The whole safety argument is the naming scheme.** `add -A` was rejected because a vault may also
/// be a project repo, and staging everything would make this app a second author of someone's index.
/// A file at `<notes dir>/<ULID>.md` is not ambiguous: that name is what `FileStore` writes and
/// nothing else produces it, so adopting exactly those cannot touch a hand-written file. A conflicted
/// path is already excluded by `unrecorded` itself.
///
/// Empty when there is no git, no repo, or nothing outstanding — the common case, costing one
/// `git status` per vault at open and nothing after.
fn outstanding(vault: &std::path::Path) -> (Vec<std::path::PathBuf>, Vec<std::path::PathBuf>) {
    if !vcs::available() {
        return (Vec::new(), Vec::new());
    }
    let notes_rel = notes_rel_of(vault);
    let (mut adopt, mut blank) = (Vec::new(), Vec::new());
    for u in vcs::unrecorded(vault, &notes_rel).unwrap_or_default() {
        let ours = std::path::Path::new(&u.path)
            .file_stem()
            .and_then(|s| s.to_str())
            .is_some_and(|stem| stem.parse::<fm_model::Id>().is_ok());
        if !ours {
            continue;
        }
        let into = if blank_new(vault, &u) { &mut blank } else { &mut adopt };
        into.push(vault.join(u.path));
    }
    (adopt, blank)
}

/// What a commit records: what this process wrote plus what [`outstanding`] adopts, **less the blank notes git
/// has never seen**. `written` still names a blank note captured in this run, so dropping it from
/// the adopted list alone would not keep it out of history.
fn to_record(vault: &std::path::Path, written: Vec<std::path::PathBuf>) -> Vec<std::path::PathBuf> {
    let (adopt, blank) = outstanding(vault);
    let mut paths = written;
    paths.retain(|p| !blank.contains(p));
    for extra in adopt {
        if !paths.contains(&extra) {
            paths.push(extra);
        }
    }
    paths
}

/// A note git has never seen whose file holds nothing (`Object::is_blank`). Unparseable is **not**
/// blank: a file this cannot read is never treated as empty.
fn blank_new(vault: &std::path::Path, u: &git::UnrecordedNote) -> bool {
    u.kind == git::UnrecordedKind::New
        && std::fs::read_to_string(vault.join(&u.path))
            .ok()
            .and_then(|t| fm_core::frontmatter::from_file(&t).ok())
            .is_some_and(|o| o.is_blank())
}

/// A note's title, or its first non-empty body line — something a human recognises, for a list that
/// would otherwise be ULIDs. `None` when the file is not there (a deleted note) or will not parse.
///
/// Reads one small file per row, and only for the bounded detail list — never for the counts.
fn title_of(full: &std::path::Path) -> Option<String> {
    let text = std::fs::read_to_string(full).ok()?;
    // The vault's own parser, not a second one — `frontmatter::from_file` is what `FileStore` reads
    // notes with, so a title shown here is the title the app would show anywhere else.
    //
    // **Fall back to the parsed BODY, never to the raw file.** The first version scanned `text`, so an
    // untitled note reported its first frontmatter key — every one of them came back titled
    // `schema: 1`. Seen on a user's phone within an hour of shipping it, where it read as "142
    // malformed notes" and nearly sent the diagnosis down a wrong path. A diagnostic that lies is
    // worse than no diagnostic, which is the whole argument for this panel existing.
    if let Ok(obj) = fm_core::frontmatter::from_file(&text) {
        if let Some(t) = obj.title.as_ref().filter(|t| !t.trim().is_empty()) {
            return Some(t.trim().to_string());
        }
        return obj
            .body
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.starts_with('#'))
            .map(|l| l.chars().take(72).collect());
    }
    // Unparseable: there is no body to speak of, so say nothing rather than quoting YAML at the user.
    None
}

/// The vault-relative notes directory (`notes` unless `vault.json` says otherwise).
///
/// Asked of the descriptor rather than hardcoded: a vault may keep its notes in `docs/`, and
/// hardcoding `notes/` is precisely the bug that had `verify` pass a vault it never opened.
fn notes_rel_of(root: &std::path::Path) -> String {
    fm_core::descriptor::notes_dir_of(root)
        .strip_prefix(root)
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "notes".to_string())
}

/// The commands that cannot move a vault, and so must **not** bump the generation.
///
/// **An allowlist, deliberately, and this direction is the safe one.** A new command left off
/// this list bumps when it perhaps need not: every client re-runs its query once, which costs a
/// SQLite read and is invisible. A new *writing* command left off a mutating list would instead
/// be silently invisible to every other client — the exact bug this counter exists to fix. So
/// the failure mode of forgetting is "slightly chatty", never "silently stale".
///
/// `ping` is here because it is the poll itself: bumping in the poll would make every client
/// see a change on every beat, forever. It bumps from *inside* its arm instead, and only when
/// the reindex actually found drift.
///
/// `open_external`/`open_skipped` hand a file to another program and change nothing here; if
/// that program then edits the note, the drift check is what catches it.
/// Which commands hold the history lock: **every command that is not a read**, so a new command
/// that writes `.git` cannot be forgotten — it is a writer unless someone lists it as a read. Plus
/// `proposal_shown`, the one read that records something, and minus the saves.
///
/// **The saves are out on purpose.** They write a note's file and the index, never `.git`, and
/// typing while a backup runs must not wait for the network. That is safe because both halves of a
/// backup that could meet a save are covered: `push` stages nothing and asks only what is staged
/// (`git diff --cached`, not `git status`), and `pull` merges under `vaults` after recording what
/// was saved. A command added here must not reach `vcs::` at all.
/// The zone the readers write on: the app's clock, or a plain refusal when it cannot be read —
/// never UTC as a stand-in (2026-10-24).
fn app_zone(app: &App) -> Result<fm_core::zone::Zone, String> {
    app.clock.zone().ok_or_else(|| {
        "this device's time zone cannot be read — choose one in Settings → Clock".to_string()
    })
}

fn takes_history(cmd: &str) -> bool {
    const SAVES: &[&str] = &[
        "update_body",
        "set_property",
        "set_properties",
        "capture",
        "create_notes",
        "delete",
        "discard_if_blank",
        "restore_note",
        "put_back_tutorials",
        "ingest",
        "ingest_chunk",
        "clip_save",
        "highlight_pdf",
        "highlight_page",
        "highlight_undo",
        // A per-device file, no vault and no git: it must not wait on the history lock.
        "set_clock",
        "set_privacy",
    ];
    cmd == "proposal_shown" || !(READ_ONLY.contains(&cmd) || SAVES.contains(&cmd))
}

const READ_ONLY: &[&str] = &[
    // The usage diary (2026-11-20): a per-device folder, never a vault.
    "diary_status",
    "diary_set",
    "diary_forget",
    "diary_note",
    // The actions table (`actions.rs`): a constant.
    "actions",
    // The library's sections (`sections.rs`, the shell): shipped files, and a count over the store.
    "sections",
    "section_summary",
    "section_notes",
    "tagged",
    "journal",
    // A note's history and its file (⋯ → History, Export; 2026-11-22, later): reads of git and disk.
    "note_history",
    "note_version",
    "note_file",
    // The app's clock (2026-10-24): a read, and the one the UI and the assistant poll.
    "clock",
    // This device's privacy switches (2026-11-17): a per-device file.
    "privacy",
    "deleted_notes",
    "mail_conversations",
    "board",
    "gallery",
    "agenda",
    "get",
    "search",
    "recent",
    "proposals",
    "backlinks",
    // Highlights for `((` and the notes due for review (`study.rs`): scans of the store, like
    // `backlinks`.
    "highlights",
    "reviews",
    "templates",
    "conflicts",
    // A read like `conflicts`: it asks git what is not recorded and changes nothing.
    "unrecorded",
    // Also a read — it groups notes by body and names what pruning *would* remove.
    "duplicates",
    // A scan for `conflict-*` keys. Changes nothing; bumping the generation for it would tell every
    // connected client the vault moved because a chip refreshed — the `paper_bibtex` lesson.
    "demoted",
    // A revwalk over merge commits per vault. Same reasoning as `demoted`: a chip refreshing is not
    // the vault moving.
    "kept_notes",
    // One `git log -1` per vault. Same reasoning as `demoted`: a chip refreshing is not the vault
    // moving, and saying it did would make every connected client refetch its workspace.
    "asset_batches",
    "last_commits",
    "activity",
    "stale",
    "thread",
    "thread_roots",
    "discussions",
    "proposal_diff",
    "proposal_content",
    "proposal_for",
    // Writes only the first time a proposal is shown, and bumps from inside its arm then, like
    // `ping`. Bumping on every call fed a loop (2026-10-15): an open review re-recorded its showing
    // on each refresh, the bump made the next beat refresh again, and the view flickered every 15 s.
    "proposal_shown",
    "asset_status",
    "resolve_asset",
    // A `store.get` and a `format!`. Absent from this list, copying a citation bumped the
    // generation and told every connected client — desktop, phone, paired tablet — that the
    // vault had changed, so each refetched its whole workspace for nothing.
    "paper_bibtex",
    "backup_status",
    // A `restic snapshots` and nothing else. It changes no vault, so bumping the generation for
    // it would tell every connected client the vault moved because somebody opened a panel —
    // exactly the `paper_bibtex` lesson.
    "backup_latest",
    "ping",
    "read_skipped",
    "list_vaults",
    "list_views",
    "run_view",
    "log_days",
    "health_trackers",
    "health_days",
    "health_guidance",
    "health_record",
    "log_recent",
    "music_library",
    "music_playlists",
    "music_notes",
    // Videos (2026-11-17): reads, like Music's.
    "video_library",
    "video_collections",
    "log_recipes",
    "log_routines",
    "log_products",
    "log_kitchen",
    "recipe_library",
    "recipe_libraries",
    "exercise_library",
    "reminders",
    "log_nutrients",
    // The library is carried in the app; a profile, a preview and a week's progress are read
    // from notes and change none.
    "plan_library",
    "plan_profile",
    "plan_preview",
    "plan_progress",
    "plan_watch",
    // The Coach (2026-11-20): its plan, calendar, progress and match proposals are read from notes.
    "coach",
    "coach_progress",
    "match_planned",
    // The food list is not in any vault. Reading it moves no note, so none of these should tell
    // a connected client the vault changed.
    "food_search",
    "food_get",
    "pack_status",
    // Reading a theme changes nothing. Writing or deleting one deliberately stays *off* this list:
    // the generation bump is what makes another machine (or the other pane) notice a theme edit,
    // for free, without a timer of its own.
    "list_themes",
    "read_theme",
    "check_path",
    // A directory listing of the managed root. Changes nothing, and bumping the generation for it
    // would tell every connected client the vault moved because a settings screen opened.
    "recoverable_vaults",
    // Asked on every keystroke while someone types a folder, exactly like `check_path`. Off this
    // list it would bump the generation each time and tell every connected client the vault had
    // changed — the `paper_bibtex` lesson, on a faster trigger.
    "check_import",
    // What a folder of watch files would become; reads the folder and the vault, writes nothing.
    "fit_preview",
    // Asked per keystroke while a new folder is typed; it changes nothing.
    "check_move_vault",
    "config",
    "probe_remote",
    "git_auth",
    "copy_status",
    "open_external",
    "open_skipped",
];

fn dispatch_inner(
    cmd: &str,
    args: &Value,
    body: &[u8],
    app: &App,
    host: &dyn Host,
    scope: &Scope,
) -> Result<Output, String> {
    let s = |k: &str| args.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let lock = || app.lock();

    match cmd {
        "board" => json(commands::board(&lock()?.store(scope), &s("groupBy")).map_err(err)?),
        "gallery" => json(commands::gallery(&lock()?.store(scope)).map_err(err)?),
        "agenda" => json(commands::agenda(&lock()?.store(scope)).map_err(err)?),
        "get" => json(commands::get(&lock()?.store(scope), &s("id")).map_err(err)?),
        "search" => json(commands::search(&lock()?.store(scope), &s("query")).map_err(err)?),
        // **"This page is in your notes"** (`source.rs`): the notes naming a page, for the browser's
        // toolbar button. A store scan like `backlinks`; asked when a tab is shown or loaded.
        "page_notes" => {
            json(crate::source::page_notes(&lock()?.store(scope), &s("url"), 20).map_err(err)?)
        }
        // **The library's kinds of notes** (`kinds.rs`): each kind's views, sources, default place and
        // hand-offs. Read-only; for the UI and Myrme. (Replaces 0.38's `sources`.)
        "kinds" => json(crate::kinds::KINDS),
        // **The library's sections** (`sections.rs`; the shell, P1): what a person navigates, each a
        // rule over notes with its views and its ＋. And, per section, a count and the newest note.
        "sections" => json(crate::sections::sections()),
        "section_summary" => {
            let hidden: Vec<String> = args
                .get("hidden")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            let days =
                args.get("days").and_then(Value::as_i64).unwrap_or(crate::sections::RECENT_DAYS);
            json(crate::sections::summary(&lock()?.store(scope), &hidden, days).map_err(err)?)
        }
        // **⋯ → History** (`decisions.md` 2026-11-22, later): a note's versions from its vault's git, and
        // one version's text. Restoring is an ordinary body write the UI makes, undoable.
        "note_history" | "note_version" => {
            let mut g = lock()?;
            let id: fm_model::Id =
                s("id").parse().map_err(|_| format!("invalid id: {}", s("id")))?;
            let obj = g.store(scope).get(id).map_err(err)?.ok_or("no such note")?;
            let path = g.config(scope, &obj.vault)?.path;
            drop(g);
            let rel = format!("notes/{id}.md");
            if cmd == "note_history" {
                let limit =
                    args.get("limit").and_then(Value::as_u64).unwrap_or(50).min(500) as usize;
                json(vcs::file_versions(&path, &rel, limit).map_err(err)?)
            } else {
                let text = vcs::file_at(&path, &rel, &s("commit")).map_err(err)?;
                let body = text
                    .as_deref()
                    .and_then(|t| fm_core::frontmatter::from_file(t).ok())
                    .map(|o| o.body);
                json(serde_json::json!({ "text": text, "body": body }))
            }
        }
        // **⋯ → Export → Markdown**: the note's own file, as the store writes it.
        "note_file" => {
            let mut g = lock()?;
            let st = g.store(scope);
            let id: fm_model::Id =
                s("id").parse().map_err(|_| format!("invalid id: {}", s("id")))?;
            let obj = st.get(id).map_err(err)?.ok_or("no such note")?;
            json(serde_json::json!({ "text": st.encode(&obj).map_err(err)?, "title": obj.title }))
        }
        "tagged" => {
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(50).min(500) as usize;
            json(crate::sections::tagged(&lock()?.store(scope), &s("tag"), limit).map_err(err)?)
        }
        // **The journal** (Home, 2026-11-23): days tagged `journal`, newest first, from a day back.
        "journal" => {
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(14).min(400) as usize;
            json(
                crate::sections::journal(&lock()?.store(scope), &s("on_or_before"), limit)
                    .map_err(err)?,
            )
        }
        "section_notes" => {
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(500).min(5000) as usize;
            json(crate::sections::notes(&lock()?.store(scope), &s("key"), limit).map_err(err)?)
        }
        "actions" => json(crate::actions::ACTIONS),
        // **Put a piece into a note** (`actions.rs`): the one way content moves in, from any gesture
        // and (later) the assistant; into an existing note (`to.note`, at its end or after a heading)
        // or a new one (`to.new`: a title, and a shelf). `base`, when given, guards the version read.
        "put" => {
            let to = args.get("to").cloned().unwrap_or(Value::Null);
            let md = s("md");
            // **What an earlier put wrote, swapped** (Undo: for nothing; an alternative: for another
            // form of the same piece). Only its first occurrence; nothing written when it is gone.
            let replace = s("replace");
            if !replace.is_empty() {
                let id = to.get("note").and_then(Value::as_str).ok_or("put: which note")?;
                let version = crate::actions::replace(
                    &mut lock()?.store(scope),
                    id,
                    &replace,
                    &md,
                    &s("base"),
                )
                .map_err(err)?;
                return json(serde_json::json!({ "id": id, "version": version }));
            }
            if md.trim().is_empty() {
                return Err("nothing to put".into());
            }
            if let Some(id) = to.get("note").and_then(Value::as_str) {
                let at = crate::actions::At::parse(
                    to.get("at").and_then(Value::as_str).unwrap_or("end"),
                );
                let version =
                    crate::actions::put(&mut lock()?.store(scope), id, &md, &at, &s("base"))
                        .map_err(err)?;
                json(serde_json::json!({ "id": id, "version": version }))
            } else if let Some(new) = to.get("new") {
                let title = new.get("title").and_then(Value::as_str).unwrap_or("").to_string();
                let tags = new
                    .get("shelf")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| vec![format!("shelf:{}", s.trim())])
                    .unwrap_or_default();
                let mut g = lock()?;
                let into = g.config(scope, &s("vault"))?;
                let draft = crate::log::NoteDraft {
                    title,
                    body: format!("{}\n", md.trim()),
                    tags,
                    start: String::new(),
                    props: Default::default(),
                };
                let made = crate::log::create_notes(&mut g.store(scope), &into.name, &[draft])
                    .map_err(err)?;
                json(made.into_iter().next().ok_or("the note was not made")?)
            } else {
                Err("put: say where (to.note or to.new)".into())
            }
        }
        "recent" => json(commands::recent(&lock()?.store(scope)).map_err(err)?),
        // The Collaboration surface's feed: every open proposal (a note carrying
        // `proposes: branch:<name>`), across vaults. A store query like `recent`, not a per-vault
        // git read — it lists proposal *notes*; whether each branch is still open is a git
        // question answered later, when the write half and the diff land.
        "proposals" => json(commands::proposals(&lock()?.store(scope)).map_err(err)?),
        // "What links here" — notes whose body references this note (a `note:` mention or an embed).
        // A store scan like `recent`, not a git read; no reverse index.
        "backlinks" => json(commands::backlinks(&lock()?.store(scope), &s("id")).map_err(err)?),
        // **Highlights for the editor's `((`** (`study.rs`, `decisions.md` 2026-11-29): `near` (the
        // notes open beside) first, then the rest, newest first. Asked once when `((` is typed.
        "highlights" => {
            let near: Vec<String> = args
                .get("near")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(200) as usize;
            json(crate::study::highlights(&lock()?.store(scope), &near, limit).map_err(err)?)
        }
        // **Highlight in a PDF** (`study.rs`): the line, with its page, in the PDF's note (made if
        // there is none, in the PDF's own vault). From the add-on's menu in Firefox's PDF viewer.
        "highlight_pdf" => {
            let mut g = lock()?;
            let reference = s("reference");
            let home = crate::study::asset_vault(&g.store(scope), &reference).map_err(err)?;
            let vault = g.config(scope, &home)?.name;
            json(
                crate::study::highlight_pdf(
                    &mut g.store(scope),
                    &vault,
                    &reference,
                    &s("text"),
                    &s("before"),
                )
                .map_err(err)?,
            )
        }
        // **Highlight on a web page** (`study.rs`): the words marked in the note keeping the page;
        // `note: null` when none holds them (the add-on keeps the page, then asks again).
        "highlight_page" => json(
            crate::study::highlight_page(
                &mut lock()?.store(scope),
                &s("url"),
                &s("text"),
                &s("before"),
            )
            .map_err(err)?,
        ),
        // Undo a highlight made from the browser: its marks off, or a PDF's line gone.
        "highlight_undo" => {
            crate::study::highlight_undo(
                &mut lock()?.store(scope),
                &s("note"),
                &s("text"),
                &s("line"),
            )
            .map_err(err)?;
            json(serde_json::json!({ "ok": true }))
        }
        // Notes whose `review` day has come (`study.rs`). Not `due`: only a task is overdue.
        "reviews" => json(crate::study::reviews(&lock()?.store(scope), &s("today")).map_err(err)?),
        "templates" => json(commands::templates(&lock()?.store(scope)).map_err(err)?),
        // **Conflicts, with their kind** — because "open it and keep the text you want" is true of
        // exactly one kind. Git is asked first and is authoritative (it is what actually blocks every
        // commit in the vault, and it is the only thing that knows *how* the two sides disagreed);
        // the body-marker scan is then unioned in for notes whose index entry git has settled but
        // whose text still carries markers. See `dto::ConflictInfo`.
        "conflicts" => {
            let mut g = lock()?;
            let scanned = commands::conflicts(&g.store(scope)).map_err(err)?;
            // The store half is scoped by `g.store(scope)`; the git half walks the vault list and
            // was not — so a conflicted path in an audience the caller cannot read was reported to
            // it, filename and all. Same rule, both halves.
            let configs: Vec<VaultConfig> =
                g.configs().into_iter().filter(|c| scope.allows(&c.name)).collect();
            let mut out: Vec<crate::dto::ConflictInfo> = Vec::new();
            let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
            for cfg in &configs {
                for c in vcs::conflicted(&cfg.path).unwrap_or_default() {
                    let Some(stem) =
                        std::path::Path::new(&c.path).file_stem().and_then(|s| s.to_str())
                    else {
                        continue;
                    };
                    if !seen.insert(stem.to_string()) {
                        continue;
                    }
                    // Prefer the indexed note. A delete/modify conflict may have no indexed note at
                    // all (this side deleted it), so fall back to a stub — the point is that every
                    // note the "waiting on you" warning names is *findable and actionable* here,
                    // never a dangling toast, and never advice the user cannot follow.
                    let note = match stem
                        .parse::<fm_model::Id>()
                        .ok()
                        .and_then(|id| g.store(scope).get(id).ok().flatten())
                    {
                        Some(obj) => crate::dto::ObjectMeta::from(&obj),
                        None => crate::dto::ObjectMeta {
                            id: stem.to_string(),
                            kind: "note".into(),
                            title: Some("a note deleted here and edited elsewhere".into()),
                            preview: format!("Unmerged in \u{201c}{}\u{201d}.", cfg.name),
                            // Only the feed carries one, and a conflict placeholder never reaches it.
                            excerpt: None,
                            status: None,
                            due: None,
                            start: None,
                            hard: false,
                            created: String::new(),
                            updated: String::new(),
                            tags: Vec::new(),
                            assets: Vec::new(),
                            props: Default::default(),
                            vault: cfg.name.clone(),
                            kind_key: "study".into(),
                        },
                    };
                    out.push(crate::dto::ConflictInfo {
                        note,
                        path: c.path.clone(),
                        vault: cfg.name.clone(),
                        code: c.kind.code().to_string(),
                        what: describe_conflict(c.kind),
                        has_markers: c.kind.has_markers(),
                    });
                }
            }
            for m in scanned {
                if seen.contains(&m.id) {
                    continue;
                }
                let vault = m.vault.clone();
                out.push(crate::dto::ConflictInfo {
                    note: m,
                    path: String::new(),
                    vault,
                    code: String::new(),
                    what: "Both versions are marked in the text.".into(),
                    has_markers: true,
                });
            }
            json(out)
        }
        // **Resolve a conflict that cannot be resolved by editing.** For a delete/modify there is no
        // text to fix: one side has no file, so the only answers are which side stands. Git's own
        // verbs are `add` (keep the file) and `rm` (keep the deletion), and neither had a UI — which
        // for a user who only ever sees the UI meant the conflict was unresolvable, and the vault
        // stayed frozen. Finishing the merge when this was the last one is part of the operation:
        // `commit_all` would otherwise leave MERGE_HEAD standing, and MERGE_HEAD is what makes it
        // refuse.
        "resolve_conflict" => {
            let keep = match s("keep").as_str() {
                "theirs" => git::Keep::Theirs,
                "mine" => git::Keep::Mine,
                // "I reconciled both versions in the editor" — the answer for a marker conflict,
                // where neither side alone is right. Refused by the backend while markers remain.
                "edited" => git::Keep::Edited,
                other => {
                    return Err(format!(
                        "keep must be \"theirs\", \"mine\" or \"edited\", not \"{other}\""
                    ))
                }
            };
            let path = s("path");
            if path.is_empty() {
                return Err("resolve_conflict needs the conflicted path".into());
            }
            let mut g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            vcs::resolve_conflict(&cfg.path, &path, keep).map_err(err)?;
            // The resolution wrote (or removed) a file behind the index's back, exactly as `pull`
            // does — re-read now rather than leave the user looking at what was there before.
            g.store(scope).reindex(Reindex::Incremental).map_err(err)?;
            // No explicit bump: `resolve_conflict` is deliberately absent from READ_ONLY, so the
            // wrapper bumps for us once this returns Ok — and only then.
            json(serde_json::json!({ "resolved": path }))
        }
        // **What the app forgot it wrote, and in which way.** Per vault: notes on disk that git does
        // not have, split by kind, with a bounded sample of detail.
        //
        // The count alone was not a diagnosis. On a user's phone it said 146, and that could have
        // meant 146 notes existing nowhere else (urgent — app-private storage is erased by an
        // uninstall) or 146 notes something was needlessly rewriting (a different bug entirely). The
        // device knew which and had no way to say it, and the phone has no other channel: no readable
        // logcat, no console, no shell. So the answer carries the kinds.
        // Identical notes, grouped. A read: it changes nothing and names what pruning would remove.
        "duplicates" => {
            let mut g = lock()?;
            json(commands::duplicates(&g.store(scope)).map_err(err)?)
        }
        // **Where a merge kept both sides of a disagreement, so a person can see it.** The condition
        // the demotion ruling attaches to itself (`decisions.md`, 2026-09-07): the loser is only not
        // "resolution by fiat" for as long as it is visible and one tap from winning.
        "demoted" => {
            let mut g = lock()?;
            json(commands::demoted(&g.store(scope)).map_err(err)?)
        }
        // **Notes a merge brought back after the other device deleted them.** The persistent half of
        // `outstanding.md` §2.12: this used to be one step line and one dismissible banner, both
        // gone by the next screen, for a decision the app made on the user's behalf.
        //
        // Read out of the merge commits that did it — a derivation over history, like `unrecorded`
        // is one over `git status` and `demoted` is one over frontmatter. No state of its own: the
        // §2.12 framing ("a chip needs its own state") turned out to be avoidable, and every other
        // persistent alert in this app is a read of on-disk truth.
        "kept_notes" => {
            let vaults: Vec<VaultConfig> =
                lock()?.configs().into_iter().filter(|c| scope.allows(&c.name)).collect();
            let mut out: Vec<commands::KeptNote> = Vec::new();
            for v in &vaults {
                // Best-effort per vault, like every other per-vault git read here: one repo that
                // will not answer must not blank the surface for the rest.
                let paths = vcs::kept_notes(&v.path).unwrap_or_default();
                if paths.is_empty() {
                    continue;
                }
                let mut g = lock()?;
                out.extend(commands::kept_notes(&g.store(scope), &v.name, &paths).map_err(err)?);
            }
            json(out)
        }
        // **"I have looked at these."** Moves the per-device watermark to the current HEAD.
        //
        // **Not in `READ_ONLY`, and not because it moves a note** — it does not. It writes a ref,
        // which is durable state a later read depends on, and the generation bump is what tells a
        // second window that the list it is showing has been answered. The alternative is two
        // screens disagreeing about whether the user has looked.
        "kept_seen" => {
            let vaults: Vec<VaultConfig> =
                lock()?.configs().into_iter().filter(|c| scope.allows(&c.name)).collect();
            for v in &vaults {
                vcs::mark_kept_seen(&v.path).map_err(err)?;
            }
            json(serde_json::json!({ "seen": true }))
        }
        // **How long each vault has been quiet.** The crude liveness fact, deliberately incurious
        // about *why* history stopped: two notes froze a vault for thirty-nine days and every
        // specific detector was either absent or blocked by the same freeze that caused it. A
        // signal that depends on no other signal working is the one that catches the next one.
        //
        // Scoped like `list_vaults`, and for the identical reason: a vault the caller may not read
        // must not be nameable here either, and "how stale is it" is itself a disclosure.
        // **How a backlog of attachments would be sent, in steps.** Read-only and local: a walk of
        // the blob store against the vault's own limit, no network and no repository access, so it
        // costs nothing to ask before offering the choice.
        //
        // Exists because the first backup from a device that has never sent attachments carries
        // every one it holds — the selection rule is a filter, not a diff — and a user's phone
        // died twice trying to push 65 of them totalling 127.2 MB. Batches are a rising size limit,
        // so each step adds only what its raise newly admits.
        "asset_batches" => {
            let g = lock()?;
            let budget = args.get("budget").and_then(|v| v.as_u64()).unwrap_or(16_000_000);
            let cfg = g.config(scope, &s("vault"))?;
            json(fm_core::blob::asset_batches(&cfg.path, budget).map_err(err)?)
        }
        "last_commits" => {
            let vaults: Vec<VaultConfig> =
                lock()?.configs().into_iter().filter(|c| scope.allows(&c.name)).collect();
            json(
                vaults
                    .iter()
                    .map(|v| LastCommit {
                        vault: v.name.clone(),
                        // Best-effort per vault: one unreadable repo must not blank the chip for
                        // every other vault, which is the failure this whole surface is against.
                        last_commit: vcs::last_commit(&v.path).unwrap_or(None),
                        last_sent: vcs::last_sent(&v.path).unwrap_or(None),
                        unsent: vcs::unpushed(&v.path).unwrap_or(None),
                    })
                    .collect::<Vec<_>>(),
            )
        }
        // **Remove the extra copies — but only ones git already has.**
        //
        // Deleting an *untracked* note is unrecoverable: there is no commit to restore it from, and
        // this codebase does not destroy user data on any path, including the ones the user asked for.
        // A tracked note is one `git checkout` away. So the order is forced: record first, prune second,
        // and this arm refuses rather than doing the dangerous half. That refusal is the safety
        // property — not a warning in a doc comment.
        //
        // Keeps the oldest copy of every family, always. The most a mistake can cost is a commit that
        // says which ids went, which is exactly what makes it undoable.
        "prune_duplicates" => {
            let mut g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            let notes_rel = notes_rel_of(&cfg.path);
            // Everything in this vault that git does not have, by id.
            let outstanding: std::collections::HashSet<String> =
                vcs::unrecorded(&cfg.path, &notes_rel)
                    .map_err(err)?
                    .into_iter()
                    .filter_map(|u| {
                        std::path::Path::new(&u.path)
                            .file_stem()
                            .map(|s| s.to_string_lossy().into_owned())
                    })
                    .collect();

            let families: Vec<commands::DuplicateFamily> = commands::duplicates(&g.store(scope))
                .map_err(err)?
                .into_iter()
                .filter(|f| f.vault == cfg.name)
                .collect();
            let at_risk: Vec<&String> = families
                .iter()
                .flat_map(|f| f.extras.iter())
                .filter(|id| outstanding.contains(*id))
                .collect();
            if !at_risk.is_empty() {
                return Err(format!(
                    "{} of these copies are not in git history yet, and deleting one would be \
                     unrecoverable. Record them first — then pruning is undoable.",
                    at_risk.len()
                ));
            }

            let mut removed = 0usize;
            let mut kept = 0usize;
            for f in &families {
                kept += 1;
                for id in &f.extras {
                    let parsed: fm_model::Id = match id.parse() {
                        Ok(i) => i,
                        Err(_) => continue,
                    };
                    commands::delete(&mut g.store(scope), &parsed.to_string()).map_err(err)?;
                    removed += 1;
                }
            }
            json(serde_json::json!({ "removed": removed, "kept": kept }))
        }
        "unrecorded" => {
            let g = lock()?;
            // Derived from `git status` over the vault list, so it needs the same filter every
            // other list-walking read has.
            let configs: Vec<VaultConfig> =
                g.configs().into_iter().filter(|c| scope.allows(&c.name)).collect();
            let mut out: Vec<crate::dto::Unrecorded> = Vec::new();
            for cfg in &configs {
                let notes_rel = notes_rel_of(&cfg.path);
                // A blank note is not work at risk: it is never recorded, and removed at open.
                let found: Vec<_> = vcs::unrecorded(&cfg.path, &notes_rel)
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|u| !blank_new(&cfg.path, u))
                    .collect();
                if found.is_empty() {
                    continue;
                }
                let count_of =
                    |k: git::UnrecordedKind| found.iter().filter(|u| u.kind == k).count();
                // **Bounded.** A vault can hold thousands; the panel needs enough rows to recognise
                // what happened, not every filename. The counts above are the complete picture.
                // **Body counts first, over the whole set.** A duplicate count is only meaningful if
                // it counted everything, so this reads every outstanding note — small files, and the
                // alternative is a number that lies by omission. Capped so a pathological vault cannot
                // turn one command into ten thousand reads.
                let mut bodies: std::collections::HashMap<String, usize> =
                    std::collections::HashMap::new();
                for u in found.iter().take(crate::dto::UNRECORDED_SCAN) {
                    if let Some(b) = body_key(&cfg.path.join(&u.path)) {
                        *bodies.entry(b).or_insert(0) += 1;
                    }
                }
                let notes = found
                    .iter()
                    .take(crate::dto::UNRECORDED_DETAIL)
                    .map(|u| {
                        let full = cfg.path.join(&u.path);
                        let meta = std::fs::metadata(&full).ok();
                        crate::dto::UnrecordedNote {
                            id: std::path::Path::new(&u.path)
                                .file_stem()
                                .map(|s| s.to_string_lossy().into_owned())
                                .unwrap_or_default(),
                            path: u.path.clone(),
                            kind: match u.kind {
                                git::UnrecordedKind::New => "new",
                                git::UnrecordedKind::Modified => "modified",
                                git::UnrecordedKind::Deleted => "deleted",
                            }
                            .to_string(),
                            // The note's own title if it parses, else its first non-empty body line —
                            // the same "name it by something a human recognises" rule the conflict
                            // labels use. A deleted note has no file to read, and says so by `None`.
                            title: title_of(&full),
                            bytes: meta.as_ref().map(|m| m.len()),
                            modified: meta
                                .as_ref()
                                .and_then(|m| m.modified().ok())
                                .map(crate::dto::stamp_of),
                            role: role_of(&full),
                            // **The note's own `created`, beside the file's mtime.** They answer
                            // different questions and I conflated them: mtime says when the *file* was
                            // written, which a copy, a restore or a migration resets wholesale. Every
                            // one of 147 rows showing the same minute looked like a one-minute burst of
                            // writes; it is equally consistent with the whole set being copied into
                            // this vault in one minute, weeks after the notes were made. `created`
                            // tells the two apart, and without it the timestamp column invites exactly
                            // the wrong conclusion.
                            created: created_of(&full),
                            copies: body_key(&full)
                                .and_then(|b| bodies.get(&b).copied())
                                .unwrap_or(1),
                        }
                    })
                    .collect();
                out.push(crate::dto::Unrecorded {
                    vault: cfg.name.clone(),
                    count: found.len(),
                    new: count_of(git::UnrecordedKind::New),
                    modified: count_of(git::UnrecordedKind::Modified),
                    deleted: count_of(git::UnrecordedKind::Deleted),
                    notes,
                });
            }
            json(out)
        }
        // Record them. Explicit, never on a timer: this stages files the app does not remember
        // writing, and that is a decision a human should make rather than a debounce.
        "record_unrecorded" => {
            let g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            let notes_rel = notes_rel_of(&cfg.path);
            // Same ordering as `commit`, for the same reason: `unrecorded` answers "nothing" for a
            // directory that is not a repository, so without this the one button that rescues
            // unstaged notes reported *"Nothing left to record"* to a user whose vault had never
            // been a repo — every note outstanding, and the surface saying there was nothing to do.
            vcs::ensure_repo(&cfg.path).map_err(err)?;
            let found: Vec<_> = vcs::unrecorded(&cfg.path, &notes_rel)
                .map_err(err)?
                .into_iter()
                .filter(|u| !blank_new(&cfg.path, u))
                .collect();
            if found.is_empty() {
                return json(serde_json::json!({ "committed": false, "notes": 0 }));
            }
            let paths: Vec<std::path::PathBuf> =
                found.iter().map(|u| cfg.path.join(&u.path)).collect();
            let message =
                format!("notes: recording {} note(s) the app had not staged", found.len());
            // **A per-commit attachment ceiling, for a staged backup.** Absent on every ordinary
            // save, which is why this is an argument rather than a mode: `assetCap` lowers the
            // vault's own `git_assets_max` for this commit only, so a caller can send a backlog as
            // a rising series of pushes instead of one pack a phone connection cannot finish.
            let cap = args.get("assetCap").and_then(|v| v.as_u64());
            let made = vcs::commit_all_capped(&cfg.path, &message, &paths, cap).map_err(err)?;
            // **When git declines, say why.** `commit_all` answers `bool`, and every reason it can
            // return `false` for collapses into that one value: an unmerged path, an unchanged tree,
            // nothing staged. The caller then reported `false` as *"Nothing left to record"* — so with
            // 147 notes outstanding and one note mid-merge, the button reassured the owner that there
            // was nothing to do, forever. A silent refusal on the one action that rescues unrecorded
            // notes is worse than an error, because it looks like success.
            //
            // The reasons are recomputed here rather than threaded through `commit_all`'s signature:
            // this is the only caller that needs to explain itself (a debounced auto-commit returning
            // `false` is the normal, quiet case), and the checks are the same two conditions the
            // backend tested, read back after the fact.
            //
            // **A conflict is now reported whether or not the commit succeeded**, which is the
            // other half of `commit_all` no longer refusing wholesale (`decisions.md`,
            // 2026-09-07). Since it commits everything except the conflicted paths, the common
            // case is `made == true` *with* notes still stuck — and saying nothing then is how
            // two notes sit unnoticed for 39 days while the count reassuringly drops to zero.
            let unmerged = vcs::conflicted(&cfg.path).map_err(err)?;
            let stuck = |n: usize| {
                format!(
                    "{n} note{} still mid-merge and left out — git cannot commit a note while \
                     both versions are in it. Open Conflicts to settle {}.",
                    if n == 1 { " is" } else { "s are" },
                    if n == 1 { "it" } else { "them" }
                )
            };
            let reason = if made {
                if unmerged.is_empty() {
                    String::new()
                } else {
                    format!("Recorded what could be recorded; {}", stuck(unmerged.len()))
                }
            } else {
                if !unmerged.is_empty() {
                    format!("Nothing new to record here: the {}", stuck(unmerged.len()))
                } else if vcs::identity(&cfg.path).is_none() {
                    "This vault has no git identity, so nothing can be committed. Set your name \
                     and email in Backup settings."
                        .to_string()
                } else {
                    format!(
                        "Git accepted no change for the {} note(s) found. Nothing was lost — the \
                         notes are still on this device.",
                        found.len()
                    )
                }
            };
            json(serde_json::json!({
                "committed": made,
                "notes": found.len(),
                "reason": reason,
            }))
        }
        // The collaboration read-model: who last edited each note, and when, straight from each
        // vault's git log — one command behind the authorship labels, the activity stream, and
        // the contributor filter. Aggregated across vaults, newest-first.
        "activity" => {
            let since = {
                let s = s("since");
                if s.is_empty() {
                    "1 year ago".to_string()
                } else {
                    s
                }
            };
            // **The revwalk runs with the guard dropped.** This arm is among the first things the
            // UI's first `refresh()` fires, and it used to hold the vault lock across one `git log`
            // per vault — so on a cold start every other command queued behind a year of history.
            // The git half needs no store and the resolution needs no git, so they are separated:
            // `vcs::activity` here, `commands::resolve_touches` after the guard is re-taken.
            //
            // Fail-fast is preserved deliberately: one vault's git erroring still fails the whole
            // command, as it did before.
            let vaults = lock()?.configs();
            let mut touched = Vec::new();
            for cfg in &vaults {
                touched.push((cfg.clone(), vcs::activity(&cfg.path, &since).map_err(err)?));
            }

            let mut g = lock()?;
            let mut all = Vec::new();
            for (_cfg, touches) in touched {
                all.extend(commands::resolve_touches(&g.store(scope), touches).map_err(err)?);
            }
            drop(g);
            all.sort_by(|a, b| b.time.cmp(&a.time));
            json(all)
        }
        // A paper from a pasted BibTeX entry, DOI, arXiv id, URL or bare title — all offline.
        // The core links no HTTP client (`fm-agent-run`'s ruling), so nothing here resolves an
        // identifier; it recognises one, and reads a citation the user already holds.
        "create_paper" => {
            let mut g = lock()?;
            let into = g.config(scope, &s("vault"))?;
            json(
                commands::create_paper(&mut g.store(scope), &s("input"), &into.name)
                    .map_err(err)?,
            )
        }
        // **A recipe read from a page the browser already has** — `recipe_from_link`'s reader with
        // no fetch: the page's bytes are the body, its address the `url` argument. Pure.
        "recipe_from_page" => {
            let url = crate::clip::address(&s("url"))?;
            json(crate::web_recipe::read(body, &url)?)
        }
        // **A page kept from formicaria's own browser** (`decisions.md` 2026-11-15). Fetches
        // nothing: the add-on sends the address, the note it built and a copy of the page. The copy
        // becomes an asset (so it is ingested first, with the guard dropped, as `ingest` does),
        // and the note is written once — through `paper_object` for a paper.
        "clip_save" => {
            let req: crate::clip::ClipRequest =
                serde_json::from_value(args.clone()).map_err(|e| format!("clip: {e}"))?;
            crate::clip::check(&req)?;
            let url = crate::clip::address(&req.url)?;
            // **The source contract** (`source.rs`): where it came from, under which name, when.
            let mut req = req;
            crate::source::stamp(&mut req.props, "web", &url, "copied");
            let vault = lock()?.config(scope, &req.vault)?.name;
            let hash = if req.snapshot.is_empty() {
                None
            } else {
                let name = crate::clip::snapshot_name(&req.title, &url);
                let meta = ingest_unlocked(
                    app,
                    scope,
                    &vault,
                    &name,
                    IngestSource::Bytes(req.snapshot.as_bytes()),
                )?;
                meta.assets.first().map(|a| a.trim_start_matches("sha256:").to_string())
            };
            let text = crate::clip::with_snapshot(&req.body, hash.as_deref());
            let mut g = lock()?;
            if req.bibtex.trim().is_empty() {
                let draft = crate::log::NoteDraft {
                    title: req.title,
                    body: text,
                    tags: req.tags,
                    start: String::new(),
                    props: req.props,
                };
                let mut made =
                    crate::log::create_notes(&mut g.store(scope), &vault, &[draft]).map_err(err)?;
                json(made.remove(0))
            } else {
                let mut obj = commands::paper_object(&req.bibtex, &vault).map_err(err)?;
                obj.body = text;
                for t in req.tags {
                    if !obj.tags.contains(&t) {
                        obj.tags.push(t);
                    }
                }
                for (k, v) in &req.props {
                    fm_core::apply_property(&mut obj, k, &crate::clip::written(v)).map_err(err)?;
                }
                g.store(scope).put(&obj).map_err(err)?;
                json(crate::dto::ObjectMeta::from(&obj))
            }
        }
        "paper_bibtex" => {
            json(commands::paper_bibtex(&lock()?.store(scope), &s("id")).map_err(err)?)
        }
        "capture" => {
            // Validate the target vault up front (unknown name → a loud error, never a
            // silent default), then route the note into it — the create-side twin of
            // `ingest`. Empty picks the default vault.
            let mut g = lock()?;
            let into = g.config(scope, &s("vault"))?;
            json(commands::capture(&mut g.store(scope), &s("body"), &into.name).map_err(err)?)
        }
        // Notes nothing has touched lately, read from git. Per vault, because history is per
        // repo — and a vault with no history is *skipped*, not reported as entirely stale:
        // "no evidence" and "old" are different answers and only one of them is true.
        "stale" => {
            let since = {
                let s = s("since");
                if s.is_empty() {
                    "90 days ago".to_string()
                } else {
                    s
                }
            };
            let mut g = lock()?;
            let mut all = Vec::new();
            for cfg in g.configs() {
                match commands::stale(&g.store(scope), &cfg.path, &since) {
                    Ok(rows) => all.extend(rows),
                    // A vault without git is not a failure of the whole query — the others
                    // still have an honest answer.
                    Err(fm_core::StoreError::Io(_)) => continue,
                    Err(e) => return Err(err(e)),
                }
            }
            json(all)
        }
        // Discussion, as notes. No `vault` argument on either, deliberately: a reply joins the
        // vault of the note it is about, because a vault is an audience.
        "reply" => {
            let mut g = lock()?;
            let meta =
                commands::reply_from(&mut g.store(scope), &s("id"), &s("body"), &s("device"))
                    .map_err(err)?;
            // A collaborator identity (the agent passes its model's) commits *this one message* under
            // it right now, so its authorship is the agent, not the vault's default — the same
            // git-author provenance a human collaborator gets from their own clone (Ruling 14).
            // Humans omit it and ride the normal batched commit under their own identity. Committing
            // only the message file leaves the user's other pending writes untouched, and a re-commit
            // by the later batch is a no-op (nothing changed). Best-effort: never fails a reply.
            let (an, ae) = (s("authorName"), s("authorEmail"));
            if !an.is_empty() && !ae.is_empty() {
                if let Ok(cfg) = g.config(scope, &meta.vault) {
                    let mine: Vec<std::path::PathBuf> = g
                        .all
                        .written(&cfg.name)
                        .into_iter()
                        .filter(|p| p.to_string_lossy().contains(&meta.id))
                        .collect();
                    if !mine.is_empty() {
                        let _ = vcs::commit_all_as(
                            &cfg.path,
                            &format!("message from {an}"),
                            &mine,
                            &an,
                            &ae,
                        );
                    }
                }
            }
            json(meta)
        }
        "thread" => json(commands::thread(&lock()?.store(scope), &s("id")).map_err(err)?),
        // A first-class discussion — a note that is the root of its own thread. `vault` is the
        // audience it joins (validated up front, unknown name refused), like `capture`.
        "create_discussion" => {
            let mut g = lock()?;
            let into = g.config(scope, &s("vault"))?;
            json(
                commands::create_discussion(&mut g.store(scope), &s("title"), &into.name)
                    .map_err(err)?,
            )
        }
        // Propose a change to an existing note: the change lands on a `proposal/<id>` branch (never
        // `main`) and a `proposes:` note records it for the Collaboration view. The target's *own*
        // vault decides the path and the size guardrails, so resolve it from the note first — and,
        // like `ingest`/`copy_note`, resolve the config to an owned value so `&mut g.store(scope)` and the
        // config can coexist. Refused (never truncated) when over a limit.
        "create_proposal" => {
            let id = s("id");
            let mut g = lock()?;
            let note_id = id.parse().map_err(|_| format!("invalid id: {id}"))?;
            // A proposed *new* note is not on `main` yet; its proposal says which vault it is in.
            let vault_name = match g.store(scope).get(note_id).map_err(err)? {
                Some(o) => o.vault,
                None => commands::vault_of_proposed(&g.store(scope), note_id)
                    .ok_or_else(|| format!("no such note: {id}"))?,
            };
            let cfg = g.config(scope, &vault_name)?;
            let limits =
                fm_core::descriptor::Descriptor::read(&cfg.path).map_err(err)?.proposal_limits;
            // An agent passes its model's identity (`authorName`/`authorEmail`) so the proposal is
            // attributed to the model; a person proposing by hand sends neither and falls back to the
            // vault's own identity. A git author is a *label*, never a trust boundary (the human merge
            // gate is the sole authority), so accepting it from the caller is fine.
            let author_name = args.get("authorName").and_then(Value::as_str);
            let author_email = args.get("authorEmail").and_then(Value::as_str);
            let author = author_name.zip(author_email);
            // The reviewer's own sentence about what they changed, optional by design: a required
            // prompt produces satisficing, not reasons, and a skipped one is itself data. It becomes
            // the commit message body — never the subject, whose prefix is the squash barrier.
            // The supervision record. Every field is optional and every one is impossible to
            // reconstruct later: a person proposing by hand supplies none of them, an agent supplies
            // the input half that its proposal is otherwise an answer without.
            let sources: Vec<String> = args
                .get("sources")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let rec = commands::Record {
                why: args.get("why").and_then(Value::as_str),
                tool: args.get("tool").and_then(Value::as_str),
                query: args.get("query").and_then(Value::as_str),
                sources: &sources,
                kind: args.get("kind").and_then(Value::as_str),
            };
            let made = commands::create_proposal_with(
                &mut g.store(scope),
                &cfg.path,
                &id,
                &s("body"),
                args.get("props").filter(|p| p.is_object()),
                &limits,
                author,
                rec,
            )
            .map_err(err)?;
            // Commit the proposal *note* (best-effort) so the Collaboration feed lists it after a
            // restart; the branch is already its own commit.
            if vcs::available() {
                let paths = g.all.written(&vault_name);
                if vcs::commit_all(&cfg.path, "backup: proposal", &paths).unwrap_or(false) {
                    g.all.clear_written(&vault_name);
                }
            }
            json(made)
        }
        // **Propose a new note** — a meeting the assistant found in an email exchange (`decisions.md`
        // 2026-10-09, *the assistant proposes meetings*). It exists only on its proposal branch until a
        // person accepts it; `about` is the conversation it came from and decides the vault.
        "propose_note" => {
            let about = s("about");
            let about_id: fm_model::Id =
                about.parse().map_err(|_| format!("invalid id: {about}"))?;
            let mut g = lock()?;
            let vault_name = g
                .store(scope)
                .get(about_id)
                .map_err(err)?
                .ok_or_else(|| format!("no such note: {about}"))?
                .vault;
            let cfg = g.config(scope, &vault_name)?;
            let limits =
                fm_core::descriptor::Descriptor::read(&cfg.path).map_err(err)?.proposal_limits;
            let mut draft = fm_model::Object::new(fm_model::Kind::Note, s("body"));
            draft.vault = vault_name.clone();
            draft.title = Some(s("title")).filter(|t| !t.trim().is_empty());
            draft.tags = args
                .get("tags")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|t| t.as_str().map(String::from)).collect())
                .unwrap_or_default();
            for key in ["start", "due", "location"] {
                let v = s(key);
                if !v.is_empty() {
                    // A time may come as a moment (RFC 3339), read onto the app's clock (2026-10-24).
                    let v = if key == "location" {
                        v
                    } else {
                        crate::clock::stamp_value(&v, app.clock().zone().as_ref())?
                    };
                    fm_core::apply_property(&mut draft, key, &v).map_err(err)?;
                }
            }
            // **A proposed recipe carries what makes it one** (2026-10-18, `/recipe`): its word and
            // its servings, so once accepted it is a recipe in Food like any other. These two and
            // nothing else — a proposal may not set an arbitrary property on a note it creates.
            if let Some(props) = args.get("props").and_then(Value::as_object) {
                for key in [crate::log::RECIPE, "servings"] {
                    let v = match props.get(key) {
                        Some(Value::String(s)) => s.clone(),
                        Some(Value::Number(n)) => n.to_string(),
                        _ => continue,
                    };
                    if !v.trim().is_empty() {
                        fm_core::apply_property(&mut draft, key, &v).map_err(err)?;
                    }
                }
            }
            let author = args
                .get("authorName")
                .and_then(Value::as_str)
                .zip(args.get("authorEmail").and_then(Value::as_str));
            let sources: Vec<String> = args
                .get("sources")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let rec = commands::Record {
                why: None,
                tool: args.get("tool").and_then(Value::as_str),
                query: args.get("query").and_then(Value::as_str),
                sources: &sources,
                kind: args.get("kind").and_then(Value::as_str),
            };
            let made = commands::propose_new_note(
                &mut g.store(scope),
                &cfg.path,
                draft,
                Some(about_id),
                &limits,
                author,
                rec,
            )
            .map_err(err)?;
            if vcs::available() {
                let paths = g.all.written(&vault_name);
                if vcs::commit_all(&cfg.path, "backup: proposal", &paths).unwrap_or(false) {
                    g.all.clear_written(&vault_name);
                }
            }
            json(made)
        }
        // **What the assistant's meeting pass reads** — every email conversation (id, title, when its
        // latest message arrived, its current start), and the meeting starts already on the agenda,
        // so it neither re-proposes a meeting an invitation already made nor one already proposed.
        // Read-only. The note bodies are read one by one through `get`, as with any other note.
        "mail_conversations" => {
            let mut g = lock()?;
            json(commands::mail_conversations(&g.store(scope)).map_err(err)?)
        }
        // The read half of review: a proposal's branch diff against `main`. Resolve the proposal
        // note's own vault (immutable store read, so no `&mut` juggling), then diff.
        "proposal_diff" => {
            let id = s("id");
            let mut g = lock()?;
            let pid = id.parse().map_err(|_| format!("invalid id: {id}"))?;
            let vault_name = g
                .store(scope)
                .get(pid)
                .map_err(err)?
                .ok_or_else(|| format!("no such proposal: {id}"))?
                .vault;
            let cfg = g.config(scope, &vault_name)?;
            json(commands::proposal_diff(&g.store(scope), &cfg.path, &id).map_err(err)?)
        }
        "proposal_content" => {
            // The proposed note (host + title + body on the branch) — for the review to show and edit.
            let id = s("id");
            let mut g = lock()?;
            match id.parse().ok().and_then(|pid| g.store(scope).get(pid).ok().flatten()) {
                Some(obj) => {
                    let path = g.config(scope, &obj.vault)?.path.clone();
                    json(commands::proposal_content(&g.store(scope), &path, &id).map_err(err)?)
                }
                None => json(serde_json::Value::Null),
            }
        }
        // Accept a proposal from the review surface — the GUI's merge button, since a UI-only user has
        // no `git merge`. Resolve the vault as `proposal_diff` does, merge the branch into main, then
        // re-read (the merge wrote the accepted note behind the index's back, like a pull). Fail-closed:
        // a conflicted merge is reported, not forced, and main is left untouched.
        "accept_proposal" => {
            let id = s("id");
            let mut g = lock()?;
            let pid = id.parse().map_err(|_| format!("invalid id: {id}"))?;
            let vault_name = g
                .store(scope)
                .get(pid)
                .map_err(err)?
                .ok_or_else(|| format!("no such proposal: {id}"))?
                .vault;
            let path = g.config(scope, &vault_name)?.path.clone();
            let outcome =
                commands::accept_proposal(&mut g.store(scope), &path, &id).map_err(err)?;
            g.store(scope).reindex(Reindex::Incremental).map_err(err)?;
            // Commit the `accepted` stamp with it, as reject commits its record: the tab may close.
            if vcs::available() {
                let paths = g.all.written(&vault_name);
                if !paths.is_empty()
                    && vcs::commit_all(&path, "backup: proposal", &paths).unwrap_or(false)
                {
                    g.all.clear_written(&vault_name);
                }
            }
            json(serde_json::json!({
                "outcome": match outcome {
                    fm_core::git::Accepted::Merged => "merged",
                    fm_core::git::Accepted::Conflicted => "conflicted",
                    fm_core::git::Accepted::AlreadyGone => "already_gone",
                }
            }))
        }
        "proposal_for" => {
            // The note's current open proposal (its PR), or null — so the note's own view can show it.
            let id = s("id");
            let mut g = lock()?;
            match id.parse().ok().and_then(|nid| g.store(scope).get(nid).ok().flatten()) {
                Some(obj) => {
                    let path = g.config(scope, &obj.vault)?.path.clone();
                    json(commands::proposal_for(&g.store(scope), &path, &id).map_err(err)?)
                }
                None => json(serde_json::Value::Null),
            }
        }
        "proposal_shown" => {
            // Fire-and-forget from the review surface: it records that a human actually looked, which
            // is what separates "left alone" from "never displayed". Idempotent, so a re-render costs
            // one read and no write, and it must never fail the screen it is reporting about.
            let id = s("id");
            let mut g = lock()?;
            let wrote = commands::mark_proposal_shown(&mut g.store(scope), &id).map_err(err)?;
            if wrote {
                app.bump();
                g.store(scope).reindex(Reindex::Incremental).map_err(err)?;
                // Only on the first sighting, so this is one commit per proposal and not one per
                // render — and, like the reject record, it must not depend on the tab outliving it.
                let vault_name = g
                    .store(scope)
                    .get(id.parse().map_err(|_| format!("invalid id: {id}"))?)
                    .map_err(err)?
                    .map(|o| o.vault)
                    .unwrap_or_default();
                if vcs::available() {
                    if let Ok(cfg) = g.config(scope, &vault_name) {
                        let path = cfg.path.clone();
                        let paths = g.all.written(&vault_name);
                        if vcs::commit_all(&path, "backup: proposal", &paths).unwrap_or(false) {
                            g.all.clear_written(&vault_name);
                        }
                    }
                }
            }
            nothing()
        }
        "reject_proposal" => {
            let id = s("id");
            let mut g = lock()?;
            let pid = id.parse().map_err(|_| format!("invalid id: {id}"))?;
            let vault_name = g
                .store(scope)
                .get(pid)
                .map_err(err)?
                .ok_or_else(|| format!("no such proposal: {id}"))?
                .vault;
            let path = g.config(scope, &vault_name)?.path.clone();
            let why = args.get("why").and_then(Value::as_str);
            commands::reject_proposal(&mut g.store(scope), &path, &id, why).map_err(err)?;
            g.store(scope).reindex(Reindex::Incremental).map_err(err)?;
            // Commit the record, exactly as `create_proposal` commits the note it writes. Left to
            // the debounced auto-commit this could be lost outright: that timer is a browser
            // `setTimeout` that dies with the tab, and with `FM_AUTO_SHUTDOWN` closing the tab *is*
            // how the app is quit. A rejection's reason is the only record of *why* — the rejected
            // text never reaches the branch — so it must not depend on the user staying around.
            if vcs::available() {
                let paths = g.all.written(&vault_name);
                if vcs::commit_all(&path, "backup: proposal", &paths).unwrap_or(false) {
                    g.all.clear_written(&vault_name);
                }
            }
            nothing()
        }
        // Every first-class discussion, newest-active first, enriched with who has posted in it.
        // Roots + counts come from the store (so they list even with no git); participants are
        // read from each vault's git log by hand — a discussion root and its replies are all
        // messages, and `activity` deliberately drops messages, so their authorship is gathered
        // here rather than reused.
        "discussions" => {
            let mut g = lock()?;
            let mut summaries = commands::discussions(&g.store(scope)).map_err(err)?;
            // Fill participants from each vault's git log, merging across vaults. A wide `--since`
            // because the roots are already listed by the store — this only adds authorship, and
            // an old-but-still-open discussion deserves its participants. No git → no authors, the
            // discussion still lists with its title and vault.
            // All of history, with no `--since` at all: both dates once used here were misread by
            // git — `1970-01-01` as local midnight (1969 UTC east of Greenwich), and `@0` as *now*,
            // which kept only commits from the current second. See `fm_core::git::ALL_HISTORY`.
            for cfg in g.configs() {
                let Ok(mut who) = commands::discussion_participants(
                    &g.store(scope),
                    &cfg.path,
                    fm_core::git::ALL_HISTORY,
                ) else {
                    continue;
                };
                for sum in &mut summaries {
                    if let Some(list) = who.remove(&sum.root.id) {
                        sum.participants = list;
                    }
                }
            }
            json(summaries)
        }
        // Every thread with messages — first-class discussions AND ordinary notes with comment
        // threads — for the study agent to watch. Not the Discussions view (that is `discussions`).
        "thread_roots" => json(commands::thread_roots(&lock()?.store(scope)).map_err(err)?),
        // Answers the value it replaced, so the UI's undo can set it back.
        "set_property" => {
            let previous = commands::set_property_answering(
                &mut lock()?.store(scope),
                &s("id"),
                &s("key"),
                &s("value"),
            )
            .map_err(err)?;
            json(serde_json::json!({ "previous": previous }))
        }
        // Answers with the new **version** — the content hash of the body just written, which
        // the caller holds and sends back as `base` on its next write. That round trip is the
        // lost-update guard for an editor that has been open across someone else's pull. See
        // `commands::update_body`, which compares `base` against `version_of(&obj.body)`.
        //
        // It is a hash, **not** the `updated` stamp this comment used to name. The stamp was the
        // original design (changed 2026-07-18) and the stale wording here and in `ipc.ts` is what
        // taught two UI conflict handlers to send one back — which no hash can ever equal, so
        // those notes conflicted permanently and silently stopped being saved.
        "update_body" => {
            let stamp =
                commands::update_body(&mut lock()?.store(scope), &s("id"), &s("body"), &s("base"))
                    .map_err(err)?;
            json(stamp)
        }
        // Answers what was deleted, so the UI's undo can put it back (`restore_note`).
        "delete" => {
            json(commands::delete_keeping(&mut lock()?.store(scope), &s("id")).map_err(err)?)
        }
        "discard_if_blank" => {
            let discarded =
                commands::discard_if_blank(&mut lock()?.store(scope), &s("id")).map_err(err)?;
            json(serde_json::json!({ "discarded": discarded }))
        }
        // **Put a deleted note back** — the session undo's path. Refuses an id that exists again.
        // Help → *Put the tutorials back* (2026-10-18): the missing ones, as shipped.
        "put_back_tutorials" => {
            let mut g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            json(crate::tutorials::put_back(&mut g.store(scope), &cfg.name).map_err(err)?)
        }
        "restore_note" => {
            let mut g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            json(commands::restore_note(&mut g.store(scope), &cfg.name, &s("file")).map_err(err)?)
        }
        // **Recently deleted** — read from each vault's own history, so it survives a restart and
        // reaches a deletion made on another device. The vault lock is not held across the git
        // subprocesses (`#seams`, *the vault lock is not held across a subprocess*).
        "deleted_notes" => {
            let days = args.get("days").and_then(Value::as_u64).unwrap_or(30) as u32;
            let configs: Vec<_> = {
                let g = lock()?;
                g.configs().into_iter().filter(|c| scope.allows(&c.name)).collect()
            };
            let mut found = Vec::new();
            for cfg in configs {
                for d in vcs::deleted_notes(&cfg.path, days).unwrap_or_default() {
                    found.push((cfg.name.clone(), d));
                }
            }
            let mut g = lock()?;
            let st = g.store(scope);
            let rows: Vec<commands::DeletedRow> = found
                .into_iter()
                .filter(|(_, d)| {
                    d.id.parse::<fm_model::Id>().is_ok_and(|id| matches!(st.get(id), Ok(None)))
                })
                .map(|(vault, d)| commands::DeletedRow {
                    title: commands::deleted_title(&d.file),
                    id: d.id,
                    vault,
                    author: d.author,
                    time: d.time,
                })
                .collect();
            json(rows)
        }
        "restore_deleted" => {
            let (vault, id) = (s("vault"), s("id"));
            let cfg = lock()?.config(scope, &vault)?;
            let days = args.get("days").and_then(Value::as_u64).unwrap_or(30) as u32;
            let found = vcs::deleted_notes(&cfg.path, days)
                .map_err(err)?
                .into_iter()
                .find(|d| d.id == id)
                .ok_or_else(|| "that note is no longer in the recent history".to_string())?;
            let mut g = lock()?;
            json(commands::restore_note(&mut g.store(scope), &cfg.name, &found.file).map_err(err)?)
        }
        // Searched across vaults: the reference names bytes, not a place. Configs are
        // cloned out and the guard dropped before touching the disk.
        "asset_status" => {
            let r = s("reference");
            let (vaults, default) = {
                let g = lock()?;
                (g.configs(), g.config(scope, "").ok())
            };
            let found = vaults
                .iter()
                .find_map(|v| commands::asset_status(&v.path, &r).ok().filter(|st| st.has_blob));
            match found {
                Some(st) => json(st),
                // Absent everywhere. Still not an error — "media absence is a warning,
                // never an error" — so answer with the default vault's honest "no". With
                // no vaults at all there is nothing to be honest *about*, and no note can
                // exist to reference it, so the default "no" is the whole answer.
                None => match default {
                    Some(v) => json(commands::asset_status(&v.path, &r).map_err(err)?),
                    None => json(commands::AssetStatus {
                        has_blob: false,
                        has_thumb: false,
                        mime: None,
                    }),
                },
            }
        }
        "resolve_asset" => {
            let (r, k) = (s("reference"), s("kind"));
            let vaults = lock()?.configs();
            vaults
                .iter()
                .find_map(|v| commands::resolve_asset_bytes(&v.path, &r, &k).ok())
                .map(Output::Bytes)
                .ok_or_else(|| format!("blob not present in any vault: {r}"))
        }
        "open_external" => {
            // Resolve, then drop the guard: handing a path to the OS can block on anything.
            // Never the thumbnail: "open this" means the file, not our small copy of it.
            let path = lock()?.find_blob(scope, &s("reference"), false)?;
            host.open_external(&path)?;
            nothing()
        }
        "commit" => {
            // Hold the lock so a commit can't snapshot the vault mid-write (a server is
            // thread-per-connection). One guard, where this used to take two: resolving
            // the vault through the same guard is what keeps that from being a
            // self-deadlock now that the store and the list share a lock.
            let mut g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            // Exactly the files this app wrote or deleted — not a directory, and certainly
            // not `-A`. A vault may also be a repo you commit to yourself, and this fires
            // five seconds after every save.
            // **Plus anything outstanding this process has no memory of writing** — and less a
            // blank note git has never seen (`to_record`; 2026-10-27, *a blank note is not kept*).
            //
            // The write list is per-process, and that precision is deliberate. But the owner's
            // report is the case it fails: *"When I press backup it should commit and push. I do
            // not commit as a user, that is a background concept."* Backup is the only durability
            // affordance in the product, so a commit that records only what *this* run happened to
            // write is not sufficient — and on Android, where the app is normally left by being
            // killed, "this run" is usually a few minutes of work while the backlog is everything
            // before it. That backlog reached 180 notes on a user's phone, in a vault with a
            // remote, and pressing Backup did not clear it.
            //
            // `App::load` already adopts them at open, which fixes the *next* commit after a
            // relaunch. It does not help a session that has been running since before the notes
            // appeared, and it made "is my work recorded?" depend on when the process happened to
            // start — which is exactly the background concept a user should never have to hold.
            // Doing it here makes the answer independent of that.
            //
            // **The safety argument is unchanged and is the naming scheme**, not the memory: a
            // file at `<notes dir>/<ULID>.md` is what `FileStore` writes and nothing else
            // produces, so this can never sweep up a hand-written file or someone's staged work.
            // It is the same filter `outstanding` has applied at open since 2026-07-31; only the
            // moment is new.
            //
            // Costs one `git status` over the notes dir per commit, on a path already debounced to
            // once per five seconds, and only for paths git does not already have.
            //
            // **The repository has to exist before we ask git what it is missing.** `unrecorded`
            // answers "nothing" for a directory that is not a repo — correctly, git cannot say
            // otherwise — and `commit_all` only creates the repo once it is already running. So on
            // the very first backup of a new vault the sweep below found nothing, `commit_all`
            // init'd the repo, staged the `.gitignore`/`.gitattributes` it had just written, and
            // answered **`committed: true`** with not one note in history. The user is told their
            // vault is backed up; `commitStep` carries a no-conflict result straight on to the push
            // and reports "synced"; and the notes only *become* visibly unrecorded afterwards,
            // because now there is a repo to be missing from. That is `outstanding.md` §2.9 — a
            // surface that will not say what it knows — and it is one line: ask first.
            //
            // Idempotent and free on every later commit (`ensure_repo` returns early on a `.git`
            // that exists); `commit_all` still calls it, so this is an ordering fix, not a second
            // responsibility. On a machine with no git at all it fails here instead of a few lines
            // down, with the same error.
            vcs::ensure_repo(&cfg.path).map_err(err)?;
            let paths = to_record(&cfg.path, g.all.written(&cfg.name));
            let made = vcs::commit_all(&cfg.path, &s("message"), &paths).map_err(err)?;
            // Cleared only once the commit actually landed: a failed commit that forgot its
            // list would leave those notes unstaged forever.
            if made {
                g.all.clear_written(&cfg.name);
            }
            // **Why nothing was committed matters.** `commit_all` refuses outright during a
            // conflicted merge — correctly, since staging conflict markers would enshrine
            // them — but it says so with the same `false` it uses for "clean tree, nothing
            // to do". Those two are opposites: one is a no-op, the other is *every
            // subsequent write silently never being committed*, for as long as the conflict
            // sits there. Answering with the conflicted notes lets the sync loop stop and
            // name them instead of reporting "synced" over a frozen vault.
            //
            // Gated on the vault actually being mid-merge, because `vcs::conflicts` shells out
            // to `git status --porcelain` — a second one, since `commit_all` already ran it —
            // and "committed nothing" is the *overwhelmingly* common answer for a debounced
            // auto-commit over a clean tree. `.git/MERGE_HEAD` is git's own marker for an
            // unfinished merge, so a stat answers the question for free in the common case.
            let conflicts = if made || !cfg.path.join(".git/MERGE_HEAD").exists() {
                Vec::new()
            } else {
                vcs::conflicts(&cfg.path).unwrap_or_default()
            };
            json(CommitResult { committed: made, conflicts })
        }
        // Answers **what the snapshot contained**, not merely that one happened. See `BackupRun`.
        "backup" => json(run_backup(app, scope, &s("vault"))?),
        // What the two backup tiers would actually do right now — the panel needs
        // this to promise the user only what it can deliver.
        "backup_status" => json(backup_status(app, scope)?),
        // **"When did this last work?"** — deliberately separate from `backup_status`, which
        // polls. See `backup_latest`.
        "backup_latest" => json(backup_latest(app, scope, &s("vault"))?),
        // The identity rides along because this is the one moment it is worth
        // asking for: a vault gaining a remote is a vault gaining an audience, and
        // from here on every commit carries a name into somebody else's clone.
        // Empty means "don't touch it" — a user whose git is already configured is
        // never asked, so the panel sends nothing.
        "set_supervision" => {
            // Two answers, always written together and explicitly — an absent key and a deliberate
            // "no" must not look identical to whoever has to answer for it later.
            let path = lock()?.config(scope, &s("vault"))?.path;
            let flag = |k: &str| args.get(k).and_then(Value::as_bool);
            let current = fm_core::descriptor::Descriptor::read(&path)
                .map(|d| d.supervision)
                .unwrap_or_default();
            let sup = fm_core::descriptor::Supervision {
                collect: flag("collect").unwrap_or(current.collect),
                publish: flag("publish").unwrap_or(current.publish),
            };
            fm_core::descriptor::Descriptor::set_supervision(&path, sup).map_err(err)?;
            // Hand back the refreshed list, as `set_git_assets_max` does: the caller re-renders
            // from the truth on disk rather than from what it hoped it wrote.
            let g = lock()?;
            json(scoped_infos(&g, scope))
        }
        "set_git_remote" => {
            let (name, email) = (s("name"), s("email"));
            // Resolved once, where it used to be resolved twice.
            let path = lock()?.config(scope, &s("vault"))?.path;
            if !name.is_empty() || !email.is_empty() {
                vcs::set_identity(&path, &name, &email).map_err(err)?;
            }
            vcs::set_remote(&path, &s("url")).map_err(err)?;
            nothing()
        }
        // **Identity on its own, with no remote in sight.**
        //
        // `set_git_remote` above can also set it, and until now that was the *only* way — fine
        // while the one moment worth asking was a vault gaining an audience. A first-run welcome
        // screen asks earlier, and for a different reason: git refuses to commit anything at all
        // without a committer, so someone who never adds a remote still needs this, or their
        // first backup fails citing a name nobody ever asked them for.
        //
        // A separate command rather than letting `set_git_remote` take an empty URL: that would
        // leave a command whose name promises a remote quietly not setting one, and the next
        // reader would have to run it to find out which it did.
        "set_identity" => {
            let path = lock()?.config(scope, &s("vault"))?.path;
            vcs::set_identity(&path, &s("name"), &s("email")).map_err(err)?;
            nothing()
        }
        "push" => {
            // **The vault lock only to find the vault** (2026-10-18). A push used to hold it across
            // the whole network transfer, so every read waited for the backup. It needs only the
            // history lock (held from `dispatch_as`): the record it sends was made by `commit`, and
            // the squash, the push, the check and any rollback are all history — no save can
            // touch them, and every other history writer waits.
            let path = lock()?.config(scope, &s("vault"))?.path;
            json(vcs::push_squashed(&path, &s("message")).map_err(err)?)
        }
        // Bring a collaborator's work home. Holds the lock for the same reason push does
        // — a merge rewrites notes under the app's feet, and the very next incremental
        // reindex is what makes them visible.
        "pull" => {
            // **Fetched without the vault lock; merged under it** (2026-10-18). Fetching is the
            // network, and touches neither the notes nor the index, so readers carry on meanwhile;
            // the history lock (from `dispatch_as`) keeps every other history writer out. The merge
            // rewrites notes under the app's feet and must be followed by the reindex that makes
            // them visible, so that half holds the vault lock as the whole pull used to.
            let name = s("vault");
            let path = lock()?.config(scope, &name)?.path;
            vcs::fetch(&path).map_err(err)?;
            let mut g = lock()?;
            // The vault list may have changed while we fetched (forgotten, moved): ask again, and
            // do nothing to a vault that is no longer where we fetched it.
            let cfg = g.config(scope, &name)?;
            if cfg.path != path {
                return Err(format!(
                    "{name} moved while its changes were being fetched — try again"
                ));
            }
            // **What was saved is recorded before anything of theirs is checked out.** A backup
            // records and then pulls as two calls, and saves carry on during the fetch; a merge
            // must never meet unrecorded work, because the safe answer to it — refusing — is a
            // failed backup, and the forced one (libgit2, until 2026-10-18) put the note back.
            // Under this guard nothing can be saved between the record and the merge. The same
            // list `commit` takes: what this process wrote plus anything outstanding in the notes
            // dir. Never during an unfinished merge, which `commit_all` refuses anyway.
            if !path.join(".git/MERGE_HEAD").exists() {
                let paths = to_record(&path, g.all.written(&cfg.name));
                if !paths.is_empty() {
                    let message = "auto: recorded before getting their changes";
                    if vcs::commit_all(&path, message, &paths).map_err(err)? {
                        g.all.clear_written(&cfg.name);
                    }
                }
            }
            let outcome = vcs::merge_fetched(&path).map_err(err)?;
            // The merge just wrote files behind the index's back. Re-read now rather
            // than leave the user staring at pre-pull content until the next heartbeat.
            g.store(scope).reindex(Reindex::Incremental).map_err(err)?;
            json(match outcome {
                git::Pulled::UpToDate => {
                    PullResult { merged: 0, conflicts: Vec::new(), kept: Vec::new() }
                }
                git::Pulled::Merged { incoming, kept } => {
                    PullResult { merged: incoming, conflicts: Vec::new(), kept }
                }
                git::Pulled::Conflicted(f) => {
                    PullResult { merged: 0, conflicts: f, kept: Vec::new() }
                }
            })
        }
        // The browser heartbeat, which doubles as **the local poll**. Liveness is the
        // transport's business and was already refreshed before dispatch; the answer here
        // is the other half: has the vault moved under us?
        //
        // `get`/`query` serve SQLite, and a full reindex only runs at `open` — so
        // without this a `git pull`, a merge driver, or an edit in Vim is *invisible*
        // to a running app. Liveness is a *separate* beat (`POST /api/alive`, lock-free);
        // this one is the poll, at 15 s and only while the tab is visible. They were split
        // precisely because riding one beat forced this to run every 3 s, taking the vault
        // lock each time. Quiet is the common case and quiet is a stat per file.
        //
        // **`since` is the client's last generation**, and the answer is a comparison rather
        // than a report. The drift flag below is still read — it is what notices Vim and the
        // merge driver — but it is *converted into* a generation bump, because a flag derived
        // from mtimes can only be true once: this very reindex writes the fresh mtimes back,
        // so a second client asking a moment later would be told nothing had happened. A
        // counter can be read by any number of clients, each at its own pace.
        //
        // A client with no `since` (0, a fresh tab) is told `changed: false` — it has just
        // loaded everything anyway — and takes the current generation to compare against next
        // time.
        // **The app's clock** (2026-10-24, *one app clock*): what the UI and the assistant read.
        "clock" => json(crate::clock::answer(&app.clock)),
        // Choose it — empty for Automatic. A per-device file; a paired device may not change it.
        "set_clock" => {
            if !scope.is_all() {
                return Err("the time zone is this computer's setting".into());
            }
            let zone = crate::clock::save(&s("zone"))?;
            app.clock.set(zone);
            app.bump();
            json(crate::clock::answer(&app.clock))
        }
        // **This device's privacy switches** (2026-11-17): what the page views and the browser apply.
        "privacy" => json(crate::privacy::answer(&crate::privacy::load())),
        // **The usage diary** (`diary.rs`, 2026-11-20): this device's, kept on it. A paired device
        // may neither read nor change it.
        "diary_status" | "diary_set" | "diary_forget" | "diary_note" if !scope.is_all() => {
            Err("the usage diary is this device's".into())
        }
        "diary_status" => json(
            crate::diary::get()
                .map(|d| d.status())
                .unwrap_or(json!({ "on": false, "kept": false })),
        ),
        "diary_set" => {
            let d = crate::diary::get().ok_or("this program keeps no usage diary")?;
            let on = args
                .get("on")
                .and_then(Value::as_bool)
                .ok_or("diary_set needs on: true or false")?;
            d.set_on(on);
            json(d.status())
        }
        "diary_forget" => {
            let d = crate::diary::get().ok_or("this program keeps no usage diary")?;
            d.forget();
            json(d.status())
        }
        // What the pages and formicaria's browser tell it, held to `diary::from_pages`'s short list.
        "diary_note" => {
            if let Some(d) = crate::diary::get() {
                for (kind, fields) in
                    crate::diary::from_pages(args.get("events").unwrap_or(&Value::Null))
                {
                    d.record(kind, fields);
                }
            }
            json(json!({}))
        }
        // Change them (only the fields given; `site_off`/`site_on`; `fire`). A paired device may not.
        "set_privacy" => {
            if !scope.is_all() {
                return Err("privacy is this device's setting".into());
            }
            let p = crate::privacy::set(args)?;
            // Every open page and formicaria's browser hear of it on the change stream.
            app.bump();
            json(crate::privacy::answer(&p))
        }
        "ping" => {
            let since = args.get("since").and_then(Value::as_u64).unwrap_or(0);
            let mut g = lock()?;
            let drift = g.store(scope).reindex(Reindex::Incremental).map_err(err)?;
            drop(g);
            if drift.updated > 0 || drift.removed > 0 {
                app.bump();
            }
            let generation = app.generation.load(Ordering::Relaxed);
            let mut g = lock()?;
            let cap = capabilities();
            json(Ping {
                changed: generation > since,
                generation,
                clock: crate::clock::answer(&app.clock),
                git: cap.git,
                restic: cap.restic,
                // Taken from the store rather than from `changed`, because this is the
                // *current* set across every vault, labelled by which one — not just what
                // this pass happened to re-read.
                skipped: g.store(scope).skipped().iter().map(SkippedOut::from).collect(),
                unopened_vaults: g
                    .all
                    .unopened()
                    .iter()
                    .map(|(name, why)| format!("{name}: {why}"))
                    .collect(),
            })
        }
        // Hand an unreadable note to whatever the platform thinks owns `.md`. This is the
        // one thing you can actually *do* about a conflicted merge from inside the app:
        // the note does not parse, so no editor of ours can open it.
        //
        // The vault+name pair is looked up in the *current* skipped set, and the path comes
        // from there — never from the caller. So the only files this can open are ones the
        // indexer just reported as broken, and a stale name from a panel left open since
        // before the fix fails closed rather than opening something else.
        "open_skipped" => {
            // Resolve, then drop the guard: handing a path to the OS can block on anything.
            let (vault, name) = (s("vault"), s("name"));
            // Resolve, then drop the guard: handing a path to the OS can block on anything.
            let path = skipped_path(&mut lock()?, scope, &vault, &name)?;
            host.open_external(&path)?;
            nothing()
        }
        // The **in-app** half of the skipped-note surface — the raw editor decisions.md #4 names as the
        // fix for a note that will not render (a genuine frontmatter conflict, or corrupt YAML). Unlike
        // `open_skipped`, which hands the path to an external editor, these work on **any device** —
        // the phone has no external editor — by reading and rewriting the raw file text directly.
        //
        // Same security model as `open_skipped`: the path is resolved from the store's *current
        // skipped set*, never from the caller, so neither can touch a file that is not a
        // currently-unreadable note. `resolve_skipped` writes exactly what it is given (files-as-truth,
        // byte-for-byte) and does not commit — the normal save/commit flow finishes the merge once the
        // note is readable again — but it reports whether the new text parses, so the UI can tell
        // "resolved" from "still has conflict markers".
        "read_skipped" => {
            let (vault, name) = (s("vault"), s("name"));
            let path = skipped_path(&mut lock()?, scope, &vault, &name)?;
            let text = std::fs::read_to_string(&path).map_err(err)?;
            json(serde_json::json!({ "text": text }))
        }
        "resolve_skipped" => {
            let (vault, name) = (s("vault"), s("name"));
            let path = skipped_path(&mut lock()?, scope, &vault, &name)?;
            std::fs::write(&path, s("text")).map_err(err)?;
            let parses = fm_core::frontmatter::from_file(&s("text")).is_ok();
            json(serde_json::json!({ "parses": parses }))
        }
        // The audiences that exist. `[]` is **the first-run signal** — the one command
        // that is meaningful with no vaults, and the reason it isn't folded into
        // `backup_status` (which shells out per vault, including a network `ls-remote`).
        // **Scoped, and it is the one place the scope is visible to the user.** The vault
        // switcher, the copy-to menu and the create-target picker are all built from this, so a
        // list that included audiences the caller cannot read would offer destinations every
        // write then refuses — and would leak the names themselves, which are not nothing: a
        // vault called "acquisition-2027" discloses whether it holds anything or not.
        "list_vaults" => {
            let g = lock()?;
            json(scoped_infos(&g, scope))
        }
        // **Which attachments travel with this vault's notes.** Written into the vault's own
        // `vault.json`, so the rule follows the vault to every device and every collaborator
        // rather than living in one browser's settings.
        //
        // `max` is a size a person writes ("2MB"), or empty/absent to turn it off. Parsed here
        // rather than in the UI so the CLI and any future frontend get the same grammar.
        "set_git_assets_max" => {
            let vault = s("vault");
            let raw = s("max");
            let max = match raw.trim() {
                "" | "off" | "none" => None,
                t => Some(fm_core::descriptor::parse_size(t).ok_or_else(|| {
                    format!("{t:?} is not a size — try 2MB, 500kB, or leave it empty for none")
                })?),
            };
            // The guard is dropped before touching the disk, and retaken to report — the same
            // shape every other arm here uses, so a slow filesystem never blocks a `ping`.
            let path = lock()?.config(scope, &vault)?.path;
            fm_core::descriptor::Descriptor::set_git_assets_max(&path, max)
                .map_err(|e| e.to_string())?;
            let g = lock()?;
            json(scoped_infos(&g, scope))
        }
        // **Whether sound and video travel with this vault's notes** (2026-11-21), under the size
        // limit above; off by default. In the vault's own `vault.json`, like the limit.
        // **Unused attachments** (2026-11-21, `storage.rs`): what no note uses, the held ones, and
        // putting them aside or back. The Deleted list is read from history first, unlocked.
        "storage_unused" | "storage_remove" => {
            let cfg = lock()?.config(scope, &s("vault"))?;
            let deleted: Vec<String> = vcs::deleted_notes(&cfg.path, 30)
                .unwrap_or_default()
                .into_iter()
                .map(|d| d.file)
                .collect();
            let mut g = lock()?;
            if cmd == "storage_unused" {
                json(
                    crate::storage::report(&g.store(scope), &cfg.name, &cfg.path, &deleted)
                        .map_err(err)?,
                )
            } else {
                let hashes: Vec<String> = args
                    .get("hashes")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                    .unwrap_or_default();
                let (files, bytes) = crate::storage::remove(
                    &mut g.store(scope),
                    &cfg.name,
                    &cfg.path,
                    &deleted,
                    &hashes,
                )
                .map_err(err)?;
                json(serde_json::json!({ "files": files, "bytes": bytes }))
            }
        }
        "storage_restore" => {
            let cfg = lock()?.config(scope, &s("vault"))?;
            let hashes: Vec<String> = args
                .get("hashes")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default();
            json(serde_json::json!({ "files": crate::storage::restore(&cfg.path, &hashes) }))
        }
        "set_git_media" => {
            let vault = s("vault");
            let sound = args.get("sound").and_then(Value::as_bool).unwrap_or(false);
            let video = args.get("video").and_then(Value::as_bool).unwrap_or(false);
            let path = lock()?.config(scope, &vault)?.path;
            fm_core::descriptor::Descriptor::set_git_media(&path, sound, video)
                .map_err(|e| e.to_string())?;
            let g = lock()?;
            json(scoped_infos(&g, scope))
        }
        // What would happen if we created a vault here — the form asks on every keystroke.
        "check_path" => {
            let path = resolve_path(&s("name"), &s("path"))?;
            let g = lock()?;
            json(check_path(
                &g,
                scope,
                app.config.as_deref(),
                app.config_writable,
                &s("name"),
                &path,
            ))
        }
        // **"Which vaults are on this device that I have not added?"** — the answer to a vault
        // removed by mistake, and to a fresh install over an existing folder.
        //
        // **Nothing for a scoped caller.** These folders are not vaults yet, so `Scope` has no
        // opinion about them and cannot be asked — which makes enumerating them a disclosure of
        // the machine's contents to a paired device that could not add one anyway. `Scope::All` is
        // the person at the keyboard, and this is a question only they get to ask.
        "recoverable_vaults" => {
            if !matches!(scope, Scope::All) {
                return json(Vec::<Recoverable>::new());
            }
            let g = lock()?;
            json(recoverable_vaults(&g))
        }
        "create_vault" => {
            json(create_vault(app, scope, &s("name"), &resolve_path(&s("name"), &s("path"))?)?)
        }
        // What importing this folder would involve — asked on every keystroke, like `check_path`.
        // The guard is taken only for the destination question; the directory walk runs with it
        // released, because a source path is whatever a person typed and may be enormous.
        "check_import" => {
            let (vault, name) = (s("vault"), s("name"));
            let path = resolve_path(&name, &s("path"))?;
            let problem = {
                let g = lock()?;
                destination_problem(&g, app, scope, &vault, &name, &path)
            };
            let (mut check, keys) = import_check(&s("source"), problem);
            // **Has this graph been imported already?** Asked only of a folder that is a graph,
            // and in one pass over the notes (`commands::imported_into`), so a person about to
            // make a second copy is told where the first one is.
            if check.format.is_some() && !keys.is_empty() {
                let mut g = lock()?;
                check.previous = commands::imported_into(&g.store(scope), &keys).map_err(err)?;
            }
            json(check)
        }
        // **A fourth way a vault gets filled**, beside create/clone/restore — and the only one
        // that *converts* rather than moving bytes. See `run_import` for where the lock is.
        // **Your own calendar, read into a vault** — `decisions.md` 2026-10-09. The body is the
        // iCalendar text, fetched by the transport (no HTTP client may enter `fm-app`); this arm only
        // converts and writes, with no model in the path.
        "calendar_sync" => {
            let ics =
                std::str::from_utf8(body).map_err(|_| "the calendar was not text".to_string())?;
            // **On the app's clock, whatever the caller sends** (2026-10-24): the store reads what
            // this writes on that clock, so any other zone moved every imported meeting (F2).
            let zone = app_zone(app)?;
            let mut g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            json(
                commands::calendar_sync(&mut g.store(scope), &cfg.name, &s("source"), ics, &zone)
                    .map_err(err)?,
            )
        }
        // **Mail, read into a vault** — `decisions.md` 2026-10-09. The body is a JSON array of Gmail
        // messages the transport fetched with a read-only token; this arm only converts and writes.
        "mail_sync" => {
            let messages: Vec<Value> = serde_json::from_slice(body)
                .map_err(|e| format!("the mail could not be read: {e}"))?;
            // On the app's clock, as the calendar's (2026-10-24, F2).
            let zone = app_zone(app)?;
            let mut g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            json(
                commands::mail_sync(&mut g.store(scope), &cfg.name, &messages, &zone)
                    .map_err(err)?,
            )
        }
        "run_import" => json(run_import(
            app,
            scope,
            &s("source"),
            &s("vault"),
            &s("name"),
            &resolve_path(&s("name"), &s("path"))?,
            import_options(args),
        )?),
        // **A watch's activity files, read into the training log** (`decisions.md` 2026-11-20; the
        // coach plan's Spec S, S1). Host-only, like the Logseq importer: both take a path on this
        // machine (`fm-serve`'s `REMOTE_DENIED`). The preview writes nothing; the import writes one
        // commit, and a second run of the same folder writes nothing at all.
        "fit_preview" => json(fit_preview(app, scope, &s("path"), &s("vault"))?),
        "import_fit" => json(import_fit(app, scope, &s("path"), &s("vault"))?),
        // **The phone's watch files** (`decisions.md` 2026-11-20, *The phone takes watch files*):
        // `files` is `[{session, name}]`, each a chunked upload (`ingest_chunk`) of one `.fit` the
        // share menu or the granted folder gave the shell. The same import as `import_fit`, one
        // commit, and no asset note. Not host-only: it reads nothing but the vault's own uploads.
        "import_fit_files" => {
            let files: Vec<(String, String)> = args
                .get("files")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .map(|f| {
                            let g = |k: &str| {
                                f.get(k).and_then(Value::as_str).unwrap_or_default().to_string()
                            };
                            (g("session"), g("name"))
                        })
                        .collect()
                })
                .unwrap_or_default();
            json(import_fit_files(app, scope, &files, &s("vault"))?)
        }
        // **A planned session as a workout file for a watch** (`decisions.md` 2026-11-20, the
        // Coach's item 6; the coach plan's S.7): the file's name and bytes (base64), for the page to
        // save or, on the phone, hand to the watch's app. Writes nothing.
        "workout_fit" => {
            let id: fm_model::Id =
                s("id").parse().map_err(|_| format!("invalid id: {}", s("id")))?;
            let note = lock()?.store(scope).get(id).map_err(err)?;
            let note = note.ok_or("That session is no longer in the vault.")?;
            json(crate::workout::for_note(&note)?)
        }
        // **Stop showing me this vault.** The fourth verb the vault list needed: three commands
        // brought a vault into being (`create_vault`, `clone_vault`, `restore_vault`) and none took
        // one away, so a vault the app had auto-created — the phone makes an empty default one on
        // first launch — could never be got rid of from inside the product. For a user who only ever
        // sees the UI that is not a papercut, it is permanent (owner, 2026-07-31: "creates only
        // confusion").
        "forget_vault" => json(forget_vault(app, scope, &s("name"))?),
        // **Moving a vault's folder** (`decisions.md#vault`, 2026-10-15): asked on every keystroke
        // while the new folder is typed, then done. Host-only — see `fm-serve`'s deny list.
        "check_move_vault" => json(check_move_vault(app, scope, &s("vault"), &s("path"))?),
        "move_vault" => json(move_vault(app, scope, &s("vault"), &s("path"))?),
        // What this installation is actually configured as — the answer to "what am I
        // operating with?". Read-only by construction and by necessity: `vaults::save` is
        // append-only and never rewrites an existing entry, so a settings screen that offered
        // to edit a vault's path or restic repo would silently no-op. Where something *is*
        // editable, it stays where it already is (the backup panel owns remotes and identity).
        //
        // Deliberately cheap — and, since 2026-09-08, actually so. This comment claimed "no
        // shelling out" while the arm carried a copy of the vault list, which spawns `git config`
        // twice per vault to derive labels and identity. The list moved out to `list_vaults`, its
        // one producer, and what is left here is true of the *machine*: the config file, the
        // environment, and what is installed. No git at all, and no lock.
        "config" => {
            let cap = capabilities();
            json(Config {
                version: option_env!("FM_VERSION").unwrap_or("dev").to_string(),
                vault_list: app.config.as_ref().map(|p| p.display().to_string()),
                vault_list_writable: app.config_writable,
                env: [
                    "FM_VAULT",
                    "FM_VAULTS",
                    "FM_CONFIG_DIR",
                    "FM_RESTIC_REPO",
                    "FM_ADDR",
                    "FM_UI_DIST",
                    "FM_AUTO_SHUTDOWN",
                ]
                .iter()
                .filter_map(|k| {
                    std::env::var(k).ok().map(|v| EnvVar { name: (*k).into(), value: v })
                })
                .collect(),
                // Capabilities, not settings: things the machine either has or does not, which
                // change what the app can do and are the commonest source of "why is this
                // greyed out". `RESTIC_PASSWORD` is reported as present/absent only — never
                // its value, which is why it is a bool and not an `env` entry.
                git: cap.git,
                // `restic_installed` here and `restic` on `BackupStatus` — two names, one fact, and
                // now one probe behind both.
                restic_installed: cap.restic,
                // Reported for the same reason git and restic are: a feature that quietly does not
                // work is one you discover on the day you needed it.
                pdf_text: fm_core::ingest::pdf_text_available(),
                // Env **or** the password formicaria keeps: setting one in the app has to move
                // this, or the panel goes on saying "no password" about a machine that has one.
                restic_password_set: cap.restic_password,
                vault_root: vaults::vault_root().map(|p| p.display().to_string()),
                ca_bundle: crate::ca_bundle::status(),
                platform: std::env::consts::OS,
            })
        }
        // The other way a vault comes into existence: someone else already has it. Same
        // registration as `create_vault`, with a clone in front and an identity behind.
        "clone_vault" => json(clone_vault(
            app,
            scope,
            &s("name"),
            &resolve_path(&s("name"), &s("path"))?,
            &s("url"),
            &s("gitName"),
            &s("gitEmail"),
        )?),
        // Can we reach this repo, and if not, why not — asked *before* a clone commits to a
        // directory. The three failures a clone cannot tell apart (typo, no credentials,
        // offline) need three different next steps.
        "probe_remote" => json(probe_remote(&s("url"))),
        // Give this machine a credential for a private repo. **Where it goes depends on the
        // platform, and that is the point** — a desktop hands it to git's own helper and keeps
        // nothing; a phone has no helper, so the app keeps it.
        "set_git_credential" => {
            let (url, token) = (s("url"), s("token"));
            if token.trim().is_empty() {
                return Err("paste a token — an empty one would just fail at push time".into());
            }
            if fm_core::git::available() {
                // The username is nearly always ignored for a PAT; every forge accepts any
                // non-empty value beside it. Default to the conventional one.
                let user = {
                    let u = s("username");
                    if u.trim().is_empty() {
                        "x-access-token".to_string()
                    } else {
                        u
                    }
                };
                fm_core::git::credential_approve(&url, &user, &token).map_err(err)?;
            } else {
                crate::secrets::save_token(&token)?;
            }
            json(git_auth(&url))
        }
        // **Media backup, configurable from the app at last.** Both halves of it were env vars and
        // hand-edited JSON: Settings said *"there is no UI for it"* about the repo, and the
        // documented answer for the password was *"a launcher you have edited yourself"*. A tier of
        // backup only reachable by editing a startup script is not a feature this product has.
        "set_restic_repo" => {
            let (vault, repo) = (s("vault"), s("repo"));
            let config = app.config.clone().ok_or(
                "there is nowhere to save the vault list on this machine — set FM_VAULTS"
                    .to_string(),
            )?;
            let mut g = lock()?;
            // Resolved through the scope, so a paired device cannot reconfigure an audience it
            // was never given — and a name that is not ours is refused before anything is written.
            let cfg = g.config(scope, &vault)?;
            // Materialise first: an `FM_VAULT`-only install has no file yet, and `set_restic`
            // edits an entry rather than inventing one. `save` leaves every known entry alone,
            // so this cannot disturb a list that already exists.
            let list = g.configs();
            vaults::save(&list, &config)?;
            let repo = Some(repo.trim()).filter(|r| !r.is_empty()).map(str::to_string);
            // The file first: if it fails nothing has changed, which is the recoverable order.
            vaults::set_restic(&cfg.name, repo.as_deref(), &config)?;
            g.set_restic(&cfg.name, repo);
            drop(g);
            json(backup_status(app, scope)?)
        }
        // One password for every repo — a per-vault one would multiply the places a secret lives,
        // and it is deliberately not written into `vaults.json`, which is a file of paths a user
        // may reasonably open or send someone while debugging.
        "set_restic_password" => {
            crate::secrets::save_restic_password(&s("password"))?;
            json(backup_status(app, scope)?)
        }
        "clear_restic_password" => {
            crate::secrets::clear_restic_password()?;
            json(backup_status(app, scope)?)
        }
        "clear_git_credential" => {
            crate::secrets::clear_token()?;
            json(git_auth(&s("url")))
        }
        // Where credentials come from here, and whether there already are any for this URL.
        "git_auth" => json(git_auth(&s("url"))),
        // The third way in: a vault you already have, in a backup, on a machine that no
        // longer exists. Same registration as the other two, with a restic restore in front.
        "restore_vault" => json(restore_vault(
            app,
            scope,
            &s("name"),
            &resolve_path(&s("name"), &s("path"))?,
            &s("repo"),
        )?),
        // The user's saved `.view` files, aggregated across every vault: a view is
        // git-tracked *in* the vault it belongs to, but the query it defines runs against
        // the whole set (so `prop: vault` can narrow, or a dashboard can span audiences).
        // A view that won't parse is listed with its error, never dropped.
        // **Saving what you arranged.** Until now a `.view` could be neither written nor deleted
        // from the UI, so the only documented way to have one was to author YAML in a text editor —
        // for a headline feature, in an app whose owner works only through the UI. This saves the
        // arrangement (renderer, and a board's grouping); editing a filter stays a file-level job
        // and `views::save_view` refuses to silently drop one.
        // **The write is only half the job.** `commit` stages the store's write list, not a
        // directory scan, so a `.view` written straight to disk is never recorded — and the save
        // dialog has always promised the opposite ("so it travels with your notes"). Enrolling the
        // path here is what makes that sentence true.
        //
        // The write list's usual safety argument is the ULID naming scheme; this widens it. The
        // justification is narrower, not broader: these are paths **this process just wrote, this
        // second**, which is the list's original meaning. It can never sweep up a hand-written file.
        "save_view" => {
            // One guard for the whole arm. Resolving the vault and then seeding the write list
            // through two separate locks would let a commit slip between them and miss the file.
            let mut g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            let (name, path) = (cfg.name.clone(), cfg.path.clone());
            let renderer: crate::views::Renderer = serde_json::from_value(
                args.get("view").cloned().unwrap_or(Value::String("board".into())),
            )
            .map_err(|_| "that is not a view kind this app can render".to_string())?;
            let group = s("group_by");
            let tag = s("tag");
            let written = crate::views::save_view(
                &path,
                &s("name"),
                renderer,
                if group.is_empty() { None } else { Some(group.as_str()) },
                if tag.is_empty() { None } else { Some(tag.as_str()) },
            )?;
            g.all.seed_written(&name, vec![written]);
            json(views_of(&name, &path))
        }
        // Deleting has to be recorded for the same reason, and a little more urgently: an
        // unrecorded deletion comes back on the next pull.
        "delete_view" => {
            let mut g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            let (name, path) = (cfg.name.clone(), cfg.path.clone());
            let removed = crate::views::delete_view(&path, &s("name"))?;
            g.all.seed_written(&name, vec![removed]);
            json(views_of(&name, &path))
        }
        // ---- Themes. A sibling of the view commands above, for the same reasons: a file in the
        // vault, named by a label a person typed, recorded in git so it reaches the other machine.
        // `MASTERPLAN.md` has specified `themes/*.css` since the start; this is that, built.
        "list_themes" => {
            let g = lock()?;
            let mut all = Vec::new();
            for v in g.configs() {
                // Stamp the vault on the way past — `list_themes` is handed a path and has no name
                // to report, and without it "delete" cannot find a theme outside the default vault.
                all.extend(themes_of(&v.name, &v.path));
            }
            json(all)
        }
        "read_theme" => {
            let path = lock()?.config(scope, &s("vault"))?.path;
            json(crate::themes::read_theme(&path, &s("name"))?)
        }
        "save_theme" => {
            let mut g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            let (name, path) = (cfg.name.clone(), cfg.path.clone());
            let written = crate::themes::save_theme(&path, &s("name"), &s("css"))?;
            g.all.seed_written(&name, vec![written]);
            json(themes_of(&name, &path))
        }
        "delete_theme" => {
            let mut g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            let (name, path) = (cfg.name.clone(), cfg.path.clone());
            let removed = crate::themes::delete_theme(&path, &s("name"))?;
            g.all.seed_written(&name, vec![removed]);
            json(themes_of(&name, &path))
        }
        // Renaming is its own command, never save-under-the-new-name plus delete: that
        // composition slips past `save_view`'s refuse-don't-flatten guard (a new name hits no
        // existing file) and would destroy a hand-written filter. Both paths reach the write list,
        // or git sees half a rename and the old file returns on the next pull.
        "rename_view" => {
            let mut g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            let (name, path) = (cfg.name.clone(), cfg.path.clone());
            let (from, to) = crate::views::rename_view(&path, &s("from"), &s("to"))?;
            g.all.seed_written(&name, vec![from, to]);
            json(views_of(&name, &path))
        }
        "rename_theme" => {
            let mut g = lock()?;
            let cfg = g.config(scope, &s("vault"))?;
            let (name, path) = (cfg.name.clone(), cfg.path.clone());
            let (from, to) = crate::themes::rename_theme(&path, &s("from"), &s("to"))?;
            g.all.seed_written(&name, vec![from, to]);
            json(themes_of(&name, &path))
        }
        "list_views" => {
            let g = lock()?;
            let mut all = Vec::new();
            for v in g.configs() {
                // Stamp the vault on the way past. `list_views` takes a path and has no name to
                // report; this loop is the only place both are in hand.
                all.extend(views_of(&v.name, &v.path));
            }
            // …then the views that came with the app, unless a vault's own file has the name.
            json(crate::views::with_shipped(all))
        }
        // Run one view by name. The file is read from whichever vault holds it; the query
        // runs against the full store. A parse error surfaces as the error body, so a broken
        // view says why rather than silently returning nothing.
        "run_view" => {
            let name = s("name");
            let mut g = lock()?;
            let mut listed = Vec::new();
            let mut vault_path = None;
            for v in g.configs() {
                let here = crate::views::list_views(&v.path);
                if vault_path.is_none() && here.iter().any(|vi| vi.name == name) {
                    vault_path = Some(v.path.clone());
                }
                listed.extend(here);
            }
            // A vault's own file first; then one that came with the app.
            let mut result = match vault_path {
                Some(path) => crate::views::run_view(&g.store(scope), &path, &name).map_err(err)?,
                None => crate::views::run_shipped(&g.store(scope), &name)
                    .ok_or_else(|| format!("no view named '{name}'"))?
                    .map_err(err)?,
            };
            result.group = crate::views::group_of(&crate::views::with_shipped(listed), &name);
            json(result)
        }
        // ── The Health diary (`health.rs`; `decisions.md#ui`, 2026-10-22) ───────────────────────────
        // What the person tracks — the tracker keys on their Health templates — and the diary over a
        // span with its counts. Both read; the diary is written with `create_notes` and
        // `set_properties` like every other log.
        "health_trackers" => {
            let mut g = lock()?;
            json(crate::health::trackers(&g.store(scope)).map_err(err)?)
        }
        // The cards, and the followed ones counted on `day` (`guidance.rs`). Following is a
        // `program: health` note written with `create_notes`; stopping gives it a `due`.
        "health_guidance" => {
            let mut g = lock()?;
            json(crate::guidance::health_guidance(&g.store(scope), &s("day")).map_err(err)?)
        }
        // The health record: every note with a `record` kind, on the Library's `health` shelf.
        "health_record" => {
            let mut g = lock()?;
            json(crate::record::health_record(&g.store(scope)).map_err(err)?)
        }
        "health_days" => {
            let mut g = lock()?;
            let weeks = args.get("weeks").and_then(Value::as_bool).unwrap_or(false);
            let store = g.store(scope);
            let zone = app.clock().zone();
            json(
                crate::health::health_days(&store, &s("from"), &s("to"), weeks, zone.as_ref())
                    .map_err(err)?,
            )
        }
        // ── Logged entries (`log.rs`; `decisions.md#data`, 2026-10-11) ───────────────────────────
        // A span of days of one log, asked for by the **name** of a totals view: what each day's
        // entries come to, how complete that is, its targets, and the entries when `rows`.
        "log_days" => {
            let mut g = lock()?;
            let mut def = crate::views::totals_named(&view_paths(&g, scope), &s("view"))?;
            let rows = args.get("rows").and_then(Value::as_bool).unwrap_or(false);
            let store = g.store(scope);
            // What the person pinned to Day is totalled too (`nutrients::pin`, 2026-10-31): the
            // view the screen was handed (`run_view`) and the days it asks for name the same values.
            let profile = crate::plan::plan_profile(&store).map_err(err)?;
            crate::nutrients::pin(&mut def, &profile);
            let mut days =
                crate::log::log_days(&store, &def, &s("from"), &s("to"), rows).map_err(err)?;
            // A ring on Day fills towards the sheet's figure when no target was set (2026-10-31).
            let year = s("to").get(..4).and_then(|y| y.parse().ok()).unwrap_or(2026);
            days.references = crate::nutrients::day_references(&def, &profile, year);
            json(days)
        }
        "log_recent" => {
            let mut g = lock()?;
            let def = crate::views::totals_named(&view_paths(&g, scope), &s("view"))?;
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(12) as usize;
            let store = g.store(scope);
            json(crate::log::log_recent(&store, &def, &s("slot"), &s("q"), limit).map_err(err)?)
        }
        // Every song, in one pass: the Songs screen asks once and filters as the person types
        // (`decisions.md#ui`, 2026-11-13, *a sixth group, Music*).
        "music_library" => json(crate::music::library(&lock()?.store(scope)).map_err(err)?),
        "music_playlists" => json(crate::music::playlists(&lock()?.store(scope)).map_err(err)?),
        // **Notes with audio in them** (2026-11-21): their embedded files that are sound, read off
        // each file's first bytes, so Music can play a note and add it to a playlist.
        "music_notes" => {
            let mut g = lock()?;
            let all = crate::music::embedded_files(&g.store(scope)).map_err(err)?;
            json(sound_only(&g, scope, all))
        }
        // **A note's audio as songs** (2026-11-21): each embedded sound file with no song yet gets
        // one — the same file, the note named as where it came from — in the note's own vault.
        // Answers the songs' ids in the note's order, so a playlist can take them.
        "songs_from_note" => {
            let mut g = lock()?;
            let all = crate::music::embedded_files(&g.store(scope)).map_err(err)?;
            let want = s("note").to_ascii_uppercase();
            let Some(note) = sound_only(&g, scope, all).into_iter().find(|n| n.id == want) else {
                return Err("that note holds no audio".into());
            };
            let drafts: Vec<crate::log::NoteDraft> = note
                .tracks
                .iter()
                .filter(|t| t.song.is_none())
                .map(|t| crate::log::NoteDraft {
                    title: if t.title.is_empty() { note.title.clone() } else { t.title.clone() },
                    body: format!(
                        "From [{}](note:{}).\n",
                        note.title.replace(['[', ']'], ""),
                        note.id
                    ),
                    props: [
                        ("log".to_string(), Value::String(crate::music::MUSIC.into())),
                        ("audio".to_string(), Value::String(t.reference.clone())),
                        ("album".to_string(), Value::String(note.title.clone())),
                    ]
                    .into_iter()
                    .collect(),
                    ..Default::default()
                })
                .collect();
            let made = if drafts.is_empty() {
                Vec::new()
            } else {
                crate::log::create_notes(&mut g.store(scope), &note.vault, &drafts).map_err(err)?
            };
            let mut fresh = made.into_iter().map(|m| m.id);
            let ids: Vec<String> = note
                .tracks
                .iter()
                .filter_map(|t| t.song.clone().or_else(|| fresh.next()))
                .collect();
            json(ids)
        }
        "video_library" => json(crate::video::library(&lock()?.store(scope)).map_err(err)?),
        "video_collections" => json(crate::video::collections(&lock()?.store(scope)).map_err(err)?),
        "log_recipes" => {
            let mut g = lock()?;
            let def = crate::views::totals_named(&view_paths(&g, scope), &s("view"))?;
            let store = g.store(scope);
            json(crate::log::log_recipes(&store, &def).map_err(err)?)
        }
        "log_nutrients" => {
            let mut g = lock()?;
            let def = crate::views::totals_named(&view_paths(&g, scope), &s("view"))?;
            let store = g.store(scope);
            // `planned: true` counts what is planned too: a day still to come is its plan.
            let planned = args.get("planned").and_then(Value::as_bool).unwrap_or(false);
            json(crate::nutrients::log_nutrients(&store, &def, &s("day"), planned).map_err(err)?)
        }
        "recipe_library" => json(crate::log::recipe_library(&s("book")).map_err(err)?),
        "recipe_libraries" => json(crate::log::recipe_libraries().map_err(err)?),
        "exercise_library" => json(crate::log::exercise_library().map_err(err)?),
        // The moments a reminder is due, from a day on. Read-only; what shows them is the shell's.
        "reminders" => {
            let mut g = lock()?;
            let store = g.store(scope);
            let days = args.get("days").and_then(Value::as_i64).unwrap_or(14);
            let zone = app.clock().zone();
            json(
                crate::reminders::reminders(&store, &s("from"), days, zone.as_ref())
                    .map_err(err)?,
            )
        }
        "log_kitchen" => {
            let mut g = lock()?;
            let store = g.store(scope);
            json(crate::log::log_kitchen(&store).map_err(err)?)
        }
        "log_products" => {
            let mut g = lock()?;
            let store = g.store(scope);
            json(crate::log::log_products(&store).map_err(err)?)
        }
        "log_routines" => {
            let mut g = lock()?;
            let def = crate::views::totals_named(&view_paths(&g, scope), &s("view"))?;
            let store = g.store(scope);
            json(crate::log::log_routines(&store, &def).map_err(err)?)
        }
        // ── Diets and regimes to follow (`plan.rs`; `decisions.md#data`, 2026-10-12) ─────────────
        // All read notes: the library leaves out what the person's profile says is not for them;
        // the person's measurements; an option with its numbers worked out for them; a week
        // measured against what they follow; and the "worth watching" set. Following one is
        // `create_notes`; stopping is `set_properties` — no write here.
        "plan_library" => {
            let mut g = lock()?;
            let store = g.store(scope);
            json(crate::plan::plan_library(&store, &s("group")).map_err(err)?)
        }
        "plan_watch" => {
            let mut g = lock()?;
            let store = g.store(scope);
            json(crate::plan::plan_watch(&store, &s("group"), &s("day")).map_err(err)?)
        }
        "plan_profile" => {
            let mut g = lock()?;
            let store = g.store(scope);
            json(crate::plan::plan_profile(&store).map_err(err)?)
        }
        "plan_preview" => {
            let mut g = lock()?;
            let store = g.store(scope);
            json(crate::plan::plan_preview(&store, &s("id"), &s("day")).map_err(err)?)
        }
        "plan_progress" => {
            let mut g = lock()?;
            let store = g.store(scope);
            // `planned: true` counts what is planned too: what a day on the menu would come to.
            let planned = args.get("planned").and_then(Value::as_bool).unwrap_or(false);
            let f = if planned { crate::plan::plan_outlook } else { crate::plan::plan_progress };
            json(f(&store, &s("group"), &s("day")).map_err(err)?)
        }
        // ── Fitness → Coach (`coach.rs`; `decisions.md` 2026-11-20, *Fitness gets a Coach tab*) ──
        // Reads: the plan in force and the Coach's own calendar (training, the Menu's meals,
        // meetings), progress per week and sport, and which imported sessions fit a planned one.
        // Putting a week on the calendar, *Next week*, moving and skipping are `create_notes` and
        // `set_properties`; the one write here is accepting a match, recorded as one step.
        "coach" => {
            let mut g = lock()?;
            let store = g.store(scope);
            json(crate::coach::coach(&store, &s("day"), &s("from"), &s("to")).map_err(err)?)
        }
        "coach_progress" => {
            let weeks = args.get("weeks").and_then(Value::as_i64).unwrap_or(8);
            let mut g = lock()?;
            let store = g.store(scope);
            json(crate::coach::coach_progress(&store, &s("day"), weeks).map_err(err)?)
        }
        "match_planned" => {
            let mut g = lock()?;
            let store = g.store(scope);
            let day = s("day");
            json(crate::coach::match_planned(&store, Some(day.as_str())).map_err(err)?)
        }
        "accept_match" => json(accept_match(app, scope, &s("planned"), &s("imported"))?),
        // ── The food list (`packs.rs`) — carried in the app and unpacked outside every vault, so
        // none of these takes the vault lock.
        "food_search" => {
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(20) as usize;
            json(crate::packs::food_search(&s("q"), limit)?)
        }
        "food_get" => json(crate::packs::food_get(&s("id"))?),
        "pack_status" => json(crate::packs::food_status()),
        // Several notes in one write, each made whole. The vault is validated up front, as for
        // `capture`.
        "create_notes" => {
            let mut g = lock()?;
            let into = g.config(scope, &s("vault"))?;
            let drafts: Vec<crate::log::NoteDraft> =
                serde_json::from_value(args.get("notes").cloned().unwrap_or(Value::Array(vec![])))
                    .map_err(|e| format!("notes: {e}"))?;
            json(crate::log::create_notes(&mut g.store(scope), &into.name, &drafts).map_err(err)?)
        }
        "set_properties" => {
            let props: std::collections::BTreeMap<String, Value> = serde_json::from_value(
                args.get("props").cloned().unwrap_or(Value::Object(Default::default())),
            )
            .map_err(|e| format!("props: {e}"))?;
            let previous = crate::log::set_properties(&mut lock()?.store(scope), &s("id"), &props)
                .map_err(err)?;
            json(serde_json::json!({ "previous": previous }))
        }
        // **Chunked upload, one slice at a time.** The raw `body` is this chunk; `session` and
        // `seq` say which upload and which position. See `fm_core::chunked` for why the session
        // lives at `<vault>/.fm-ingest/` and why `seq` is checked rather than trusted.
        //
        // Bounds the transient at one chunk regardless of the file's size, which is what lifts
        // the 16 MB ceiling `ingest` below still needs — that one holds the whole file in memory
        // several times over, so its limit is a memory limit wearing a size limit's clothes.
        "ingest_chunk" => {
            let session = s("session");
            let seq = args.get("seq").and_then(Value::as_u64).unwrap_or(0) as u32;
            let g = lock()?;
            let into = g.config(scope, &s("vault"))?;
            let total = fm_core::chunked::append(&into.path, &session, seq, body).map_err(err)?;
            // The running total is the caller's progress bar and its correctness check: a
            // frontend that has sent more than the file weighs knows something went wrong
            // without waiting for the finish.
            json(serde_json::json!({ "session": session, "received": total }))
        }
        // Assemble, ingest, and write the asset note — the same note `ingest` writes, from the
        // same function, because the only real difference between the two paths is how the bytes
        // arrived.
        "ingest_finish" => {
            let name = {
                let n = s("name");
                if n.is_empty() {
                    "asset".to_string()
                } else {
                    n
                }
            };
            json(ingest_unlocked(
                app,
                scope,
                &s("vault"),
                &name,
                IngestSource::Session(&s("session")),
            )?)
        }
        // Abandon an upload and reclaim its bytes — what a cancel button calls. Not required for
        // correctness (the sweep would get it) and offered anyway, because "cancel" that leaves
        // a gigabyte on a phone until tomorrow is not a cancel.
        "ingest_cancel" => {
            let g = lock()?;
            let into = g.config(scope, &s("vault"))?;
            fm_core::chunked::discard(&into.path, &s("session")).map_err(err)?;
            nothing()
        }
        // Binary upload: the raw `body` IS the file, which is exactly why its name and
        // vault arrive as `args` rather than in it.
        "ingest" => {
            let name = {
                let n = s("name");
                if n.is_empty() {
                    "asset".to_string()
                } else {
                    n
                }
            };
            // Into the vault the caller names — the blob lands beside the notes that
            // will reference it, and never in an audience that shouldn't have it. Both
            // the path and the name, so the bytes and the asset note land in the *same*
            // vault: splitting them puts the file in one audience and its note in another.
            //
            // The owned `config` is what makes this borrow-check: `&mut g.store(scope)` and a
            // `&VaultConfig` borrowed from the same guard cannot coexist.
            // **Zero bytes is a transport failure, not a file.** Storing it silently is what made
            // a phone photo unrenderable: the empty blob hashes to `e3b0c442…b855`, ingest
            // reported success, and the note got a reference to nothing. Every capture produced
            // the same hash and nothing said so.
            //
            // Refused here rather than only in the UI because this is the seam every frontend
            // crosses, and the cost is asymmetric: attaching a genuinely empty file gains
            // nothing, while accepting one hides a broken byte path behind a success message.
            if body.is_empty() {
                return Err(format!(
                    "{name} arrived with no bytes — nothing was stored. The file did not reach \
                     the vault; this is a transport problem, not a problem with the file."
                ));
            }
            json(ingest_unlocked(app, scope, &s("vault"), &name, IngestSource::Bytes(body))?)
        }
        // Copy a note into another vault. Restrictive by default (only the prose travels);
        // `with_assets` opts in to carrying the first-degree blobs. Validate the target up
        // front, hand `copy_note` every vault's (name, path) so it can locate/copy blobs, then
        // version the new note in its own vault (best-effort — a solo user's own repo).
        "copy_note" => {
            let with_assets = args.get("with_assets").and_then(Value::as_bool).unwrap_or(false);
            let mut g = lock()?;
            let into = g.config(scope, &s("vault"))?;
            let vault_paths: Vec<(String, PathBuf)> =
                g.configs().into_iter().map(|c| (c.name, c.path)).collect();
            let result = commands::copy_note(
                &mut g.store(scope),
                &s("id"),
                &into.name,
                &vault_paths,
                with_assets,
            )
            .map_err(err)?;
            if vcs::available() {
                let paths = g.all.written(&into.name);
                if vcs::commit_all(&into.path, "backup: copy note", &paths).unwrap_or(false) {
                    g.all.clear_written(&into.name);
                }
            }
            json(result)
        }
        // Pre-check for the copy popover: does the target vault already hold a copy of this
        // note? Drives the "this will replace the existing copy" warning.
        "copy_status" => {
            let mut g = lock()?;
            let into = g.config(scope, &s("vault"))?;
            json(commands::copy_status(&g.store(scope), &s("id"), &into.name).map_err(err)?)
        }
        // Recede a copy: delete the copied note from the target vault and take back the blobs
        // this copy newly wrote (only those nothing else there still references).
        "uncopy_note" => {
            let blobs: Vec<String> = args
                .get("blobs")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let mut g = lock()?;
            let into = g.config(scope, &s("vault"))?;
            let vault_paths: Vec<(String, PathBuf)> =
                g.configs().into_iter().map(|c| (c.name, c.path)).collect();
            commands::uncopy_note(&mut g.store(scope), &s("id"), &into.name, &blobs, &vault_paths)
                .map_err(err)?;
            if vcs::available() {
                let paths = g.all.written(&into.name);
                if vcs::commit_all(&into.path, "backup: undo copy", &paths).unwrap_or(false) {
                    g.all.clear_written(&into.name);
                }
            }
            nothing()
        }
        other => Err(format!("unknown command: {other}")),
    }
}

/// Where a blob really is — resolved across every vault, for a transport that wants to
/// stream the bytes itself rather than take them through [`Output::Bytes`].
///
/// This is the read path behind a streaming blob route: `resolve_asset` buffers the whole
/// file to hand it back, which is the wrong shape for a 300 MB video. Handing back the
/// *path* lets the shell open it and stream.
pub fn blob_path(app: &App, scope: &Scope, reference: &str) -> Result<PathBuf, String> {
    app.lock()?.find_blob(scope, reference, false)
}

/// The blob route's resolver, able to ask for the derived thumbnail. Scoping is unchanged — the
/// vault is still chosen by which one holds the blob, so a new query parameter cannot reach an
/// audience the caller was not given.
pub fn blob_path_of_kind(
    app: &App,
    scope: &Scope,
    reference: &str,
    thumb: bool,
) -> Result<PathBuf, String> {
    app.lock()?.find_blob(scope, reference, thumb)
}

impl Vaults {
    /// **The vaults this caller is an audience for**, as a `Store`.
    ///
    /// Every read path in `dispatch` goes through here, which is the point: narrowing the set a
    /// query *runs over* is the only version that cannot be forgotten. Filtering results after a
    /// federated read would mean the other audience's notes had already been loaded to be
    /// dropped again, and every future read path would have to remember to do it.
    ///
    /// [`Scope::All`] — every caller that existed before a tablet could pair, including
    /// `fm-cli`, the phone and the study agent — costs nothing: `Scoped` with no list delegates
    /// straight through.
    fn store<'a>(&'a mut self, scope: &'a Scope) -> Scoped<'a> {
        // A food entry is read with its numbers from the food list as it is now (`packs::resolve`).
        Scoped::new(&mut self.all, scope.names()).with_resolver(crate::packs::resolve)
    }

    /// A named vault; an empty name means the default (the first).
    ///
    /// Returns an **owned** config, not a reference: a `&VaultConfig` borrowed from the
    /// guard would conflict with `&mut self.all` in the very arms that need both
    /// (`ingest`), and it is three allocations against a caller that is usually about to
    /// fork `git`.
    ///
    /// An **unknown** name is an error, never a fallback. Quietly writing a note meant
    /// for "lab" into "personal" is a disclosure that git history makes permanent, and
    /// the reverse silently loses the note — so a typo has to be loud. With **no** vaults
    /// there is no default to fall back to either, which is the first run and says so.
    ///
    /// **This is where "which vault" is decided, so it is where the scope has to bite.** The
    /// arms resolve the target here and hand the *name* onward, which means a scoped caller
    /// would never reach `Scoped`'s own routing check — `capture` with no vault would resolve
    /// to `list[0]` and file a tablet's note into an audience it cannot read. A vault outside
    /// the scope is reported exactly as one that does not exist: a caller must not be able to
    /// probe for the names of audiences it was not given.
    fn config(&self, scope: &Scope, name: &str) -> Result<VaultConfig, String> {
        let mut mine = self.list.iter().filter(|v| scope.allows(&v.name));
        if self.list.is_empty() {
            return Err("no vaults configured — create one first".into());
        }
        if name.is_empty() {
            // The first vault **this caller can see**, which for `Scope::All` is `list[0]` and
            // therefore unchanged.
            return mine
                .next()
                .cloned()
                .ok_or_else(|| "no vault is shared with this device".to_string());
        }
        mine.find(|v| v.name == name).cloned().ok_or_else(|| format!("no vault named '{name}'"))
    }

    /// An owned snapshot, so callers can drop the guard before doing I/O — which
    /// `backup_status` must, since it shells out to `git ls-remote` per vault and would
    /// otherwise block every `ping` for a network round trip.
    fn configs(&self) -> Vec<VaultConfig> {
        self.list.clone()
    }

    /// Bring a vault into the live set — the whole point being that creating one must not
    /// need a restart. Pushes **both** halves, so `store` and `list` cannot disagree, and
    /// **appends**: `list[0]` is the default that receives every fresh capture, so
    /// inserting would silently move where new notes land.
    fn add(&mut self, cfg: VaultConfig, store: fm_core::FileStore) {
        self.all.add(store);
        self.list.push(cfg);
    }

    /// Point a vault's media backup at a repository, in the live set.
    ///
    /// The **memory** half of `vaults::set_restic`; the file is the other half. Both, or the
    /// running app disagrees with the file it will reload from — the same failure `forget`
    /// orders its two steps to avoid.
    fn set_restic(&mut self, name: &str, repo: Option<String>) -> bool {
        match self.list.iter_mut().find(|c| c.name == name) {
            Some(c) => {
                c.restic = repo;
                true
            }
            None => false,
        }
    }

    /// Drop a vault from the live set. Both halves again, for the same reason.
    /// Take a vault's store out of the live set, **keeping its entry in the list** — the first
    /// half of a move (`move_vault`). Its files can then move with nothing writing to them: a
    /// write routed to it fails loudly instead of landing in a copy about to be left behind.
    fn detach(&mut self, name: &str) -> bool {
        self.all.remove(name)
    }

    /// Put a vault's store back, at `path`, **in its place**: the list entry keeps its position,
    /// and the store goes where that position says among the vaults that are open — the first
    /// vault is the default for new notes, and a move must not change which one that is.
    fn reattach(&mut self, name: &str, path: PathBuf, store: fm_core::FileStore) {
        let open = self.all.names().iter().map(|n| n.to_string()).collect::<Vec<_>>();
        let index = self
            .list
            .iter()
            .take_while(|c| c.name != name)
            .filter(|c| open.contains(&c.name))
            .count();
        if let Some(c) = self.list.iter_mut().find(|c| c.name == name) {
            c.path = path;
        }
        self.all.insert(index, store);
    }

    fn remove(&mut self, name: &str) -> bool {
        let had = self.all.remove(name);
        let before = self.list.len();
        self.list.retain(|c| c.name != name);
        had || self.list.len() != before
    }

    /// Where a blob really is. **Every vault is searched**, because a `sha256:`
    /// reference deliberately does not say which vault holds the bytes — and it should
    /// not: that is what keeps a cross-vault `note:`/`asset:` link free, and what lets
    /// ULIDs be the only identifier anyone needs. Content-addressing makes searching
    /// *correct* rather than merely convenient: whichever vault answers, the bytes hash
    /// to the reference, so they are the same bytes. Vault-scoping references would
    /// re-couple a note to a location and break the links.
    ///
    /// **That reasoning holds only for a caller entitled to every vault**, which was every
    /// caller until a device could pair. Content-addressing cuts the other way here: blobs are
    /// deduplicated by hash, so a reference a collaborator legitimately learns from the shared
    /// vault resolves against the *private* vault's blob store too — the same bytes, and
    /// therefore the same answer, from an audience they were never given. So the search is over
    /// the vaults this caller can see. `Scope::All` restores the original behaviour exactly.
    fn find_blob(&self, scope: &Scope, reference: &str, thumb: bool) -> Result<PathBuf, String> {
        for v in self.list.iter().filter(|v| scope.allows(&v.name)) {
            if let Ok(p) = commands::blob_path_of_kind(&v.path, reference, thumb) {
                return Ok(p);
            }
        }
        Err(format!("blob not present in any vault: {reference}"))
    }
}

/// Resolve a currently-unreadable note's path from the store's skipped allowlist — the shared security
/// gate for `open_skipped`/`read_skipped`/`resolve_skipped`. The path comes from the indexer's own
/// skipped set, never from the caller, so none of the three can be tricked into naming an arbitrary
/// file (a traversal, `/etc/passwd`, a readable note in another vault). Takes the live lock guard so
/// all three arms resolve against the same borrowed set.
///
/// **Scoped, and that is a fourth thing it gates.** The skipped set spans every vault, so without
/// this a paired device could name an unreadable note in an audience it was never given and be
/// handed its path — the same disclosure the traversal guard exists to prevent, arriving by the
/// front door.
fn skipped_path(
    g: &mut MutexGuard<'_, Vaults>,
    scope: &Scope,
    vault: &str,
    name: &str,
) -> Result<PathBuf, String> {
    g.store(scope)
        .skipped()
        .iter()
        .find(|sk| sk.vault == vault && sk.name == name)
        .map(|sk| sk.path.clone())
        .ok_or_else(|| {
            format!(
                "not a currently-unreadable note: {vault}/{name} — it may have been fixed already"
            )
        })
}

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// The views in one vault, each stamped with the vault that holds it.
///
/// **Every arm that returns a list must go through this.** The `list_*` arms stamp while iterating
/// the configs; a write arm has only one vault in hand and it is easy to return the bare list — but
/// the UI keeps whatever comes back, so an unstamped reply silently blanks the vault on every row
/// and the *next* delete or rename resolves against the default vault instead. Found by running the
/// built binary and reading the JSON, not by a test.
/// The vault folders this caller may read a view from — what `totals_named` searches.
fn view_paths(g: &Vaults, scope: &Scope) -> Vec<std::path::PathBuf> {
    g.configs().into_iter().filter(|c| scope.allows(&c.name)).map(|c| c.path).collect()
}

fn views_of(name: &str, path: &std::path::Path) -> Vec<crate::views::ViewInfo> {
    crate::views::list_views(path)
        .into_iter()
        .map(|mut v| {
            v.vault = name.to_string();
            v
        })
        .collect()
}

/// The themes in one vault, stamped. Same rule, same reason as [`views_of`].
fn themes_of(name: &str, path: &std::path::Path) -> Vec<crate::themes::ThemeInfo> {
    crate::themes::list_themes(path)
        .into_iter()
        .map(|mut t| {
            t.vault = name.to_string();
            t
        })
        .collect()
}

fn json<T: serde::Serialize>(v: T) -> Result<Output, String> {
    serde_json::to_vec(&v).map(Output::Json).map_err(|e| e.to_string())
}

/// Success with nothing to say. An empty JSON payload, not `null` — the commands that use
/// this report by not failing.
fn nothing() -> Result<Output, String> {
    Ok(Output::Json(Vec::new()))
}

/// The heartbeat's answer: did anything change that the tab is not showing?
/// A bool, not a count — the UI's only choice is whether to re-run its query.
#[derive(serde::Serialize)]
struct Ping {
    changed: bool,
    /// The vaults' current generation — see [`App::generation`]. The client stores it and
    /// sends it back as `since` on the next beat; `changed` above is just `generation > since`.
    ///
    /// It is returned rather than kept server-side because the server has no idea how many
    /// clients there are, and must not start guessing: a per-client cursor would need identity,
    /// eviction, and a definition of "gone". The client holding its own cursor makes N clients
    /// cost exactly nothing, and a client that misses a beat catches up on the next one.
    generation: u64,
    /// **The app's clock** (2026-10-24), so a change of zone — chosen, or the computer's — reaches
    /// every page within one beat.
    clock: Value,
    /// Whether this machine has git at all. **Not a dependency — a capability.** The tab
    /// uses it to stop firing an auto-commit every 5s at a binary that isn't there, and
    /// to say so once instead of failing silently forever. Rides the heartbeat because
    /// the check is cached and the tab already beats.
    git: bool,
    /// Whether restic is on this machine — the same kind of claim as `git`, for the same
    /// reason, and now load-bearing rather than cosmetic: restoring a vault from a backup is
    /// one of the ways a vault is acquired, and the form must not offer a route it cannot
    /// take. Android is precisely this case — it has no restic and never will — so the option
    /// is absent there rather than present and failing.
    restic: bool,
    /// Notes that could not be read, as `vault: filename: why`.
    ///
    /// **The app knew this and only told a terminal.** A vault opens even when a note is
    /// unparseable — usually a conflicted merge, and refusing to start would take away the
    /// app you need to fix it — but those notes are then absent from *every* view. That was
    /// printed to stderr at startup, which in a browser-first product means nobody sees it:
    /// the note is simply gone, with no reason given and no way to ask.
    ///
    /// Rides the heartbeat rather than being its own command because it must stay current —
    /// a conflicted note appears mid-session, when a pull lands, not at startup. Almost
    /// always empty, so it costs a `[]` per beat.
    skipped: Vec<SkippedOut>,
    /// **Vaults that are configured and could not be opened**, as `name: why`.
    ///
    /// Exactly the same argument as `skipped` one field up, one level out: `MultiStore::open` used to
    /// refuse *every* vault when one would not open — the whole app, over one folder — and the escape
    /// hatch it documents ("delete `index.sqlite` and reopen") needs a shell the phone does not have.
    /// It now opens the rest, which is only an improvement if the missing one is *named*: a vault
    /// that silently is not there is indistinguishable from data loss to the person who put notes in
    /// it. Rides the heartbeat for the same reason — a vault can become unopenable mid-session (an
    /// unplugged drive, a directory moved) — and is almost always empty.
    unopened_vaults: Vec<String>,
}

/// One unreadable note, as the UI sees it.
///
/// **Deliberately without the path.** The panel does not need it — it names the note back
/// to `open_skipped`, which resolves the path itself — and a filesystem path is not
/// something to hand a browser for free. Keeping the resolution server-side is also what
/// makes the skipped set an allowlist rather than an argument: there is no path a caller
/// can name, so there is no traversal to guard against.
#[derive(serde::Serialize)]
struct SkippedOut {
    vault: String,
    name: String,
    reason: String,
}

impl From<&fm_core::SkippedNote> for SkippedOut {
    fn from(s: &fm_core::SkippedNote) -> Self {
        Self { vault: s.vault.clone(), name: s.name.clone(), reason: s.reason.clone() }
    }
}

/// What a commit did. **`conflicts` is worth reporting whichever way `committed` went**, and since
/// 2026-09-07 the interesting case is both at once: `commit_all` commits every path except the
/// conflicted ones, so the ordinary outcome mid-merge is `committed: true` with notes still stuck.
/// Those notes are not in history and will not be until a human settles them — but the vault is no
/// longer frozen behind them, which is the whole of `decisions.md`'s *a conflict blocks its own
/// notes and nothing else*. A caller that only speaks up when `committed` is false says nothing at
/// all in the case that actually happens.
#[derive(serde::Serialize)]
struct CommitResult {
    committed: bool,
    conflicts: Vec<String>,
}

/// What a pull did. `conflicts` non-empty is a *result*, not an error: those notes have
/// markers in their body (the `.md` driver keeps them out of the frontmatter), so they
/// still open in the editor for a human to settle.
#[derive(serde::Serialize)]
struct PullResult {
    merged: u32,
    conflicts: Vec<String>,
    /// Notes the other device had deleted while this one edited them, kept rather than left to
    /// freeze the vault (`decisions.md`, 2026-09-07). **The caller must say so**: this is a
    /// decision the app made on the user's behalf, and one it can undo in a tap — "keep this
    /// device's version" in Needs resolution honours the deletion after all.
    kept: Vec<String>,
}

/// A vault, as the sidebar and the first-run screen need it. Deliberately **not**
/// [`VaultStatus`]: that one is about a *remote* and shells out to `git ls-remote` per
/// vault, and making the first-run screen — the thing shown when no vaults exist — depend
/// on the app's slowest, git-flavoured command would be backwards.
/// What the machine is configured as. See the `config` arm for why this is read-only.
#[derive(serde::Serialize)]
struct Config {
    /// Which build this is — the release tag, or `dev` for anything built locally.
    ///
    /// **Baked in at build time, because the crates have no version of their own.** The
    /// workspace is `0.0.0` and always has been; the real version exists only as the git tag the
    /// release workflow builds from, so it arrives through `FM_VERSION` and falls back to `dev`
    /// when nobody set it. `option_env!`, not `env!`: an ordinary `cargo build` must not fail for
    /// want of a release variable.
    ///
    /// **Why it is here at all.** Each release unpacks into its own folder and the vault lives
    /// inside it, so a user updating ends up with two formicaria folders and no way to tell which
    /// one they are looking at — from inside the app there was no version anywhere.
    ///
    /// **This was "a string to read, nothing more: no comparison, no update check, nothing that
    /// phones home" until 2026-09-10**, when the app gained the ability to update itself
    /// (`decisions.md`, *the app updates itself in place, and the folder stops moving*). The
    /// clause is superseded, but **this field is not what changed**: comparing versions, checking
    /// for a release and fetching one all live in `fm-serve`'s update routes, which own their own
    /// state. `config` still answers only what is true of the *machine*, and still shells out to
    /// nothing — *one producer per fact*, and opening Settings must never be a reason to hit the
    /// network. Do not grow an `update_available` here.
    version: String,
    /// The vault list file we would write, or `None` when this machine has no config
    /// directory at all — in which case nothing can be persisted, which is worth saying.
    vault_list: Option<String>,
    /// False also means "we could not parse what is there", not merely "no permission" — and
    /// in that case we will never overwrite it. Both are worth showing.
    vault_list_writable: bool,
    // **The vault list is not here.** `list_vaults` produces it, and this carried a second copy —
    // which the settings screen then joined back against a third, `restic`, by name. One fact, one
    // producer: `restic_repo` is on `VaultInfo` now, and this arm answers only what is true of the
    // *machine* rather than of any vault.
    env: Vec<EnvVar>,
    git: bool,
    /// Restic on this machine, distinct from `restic_password_set` (configured) and from
    /// `restic` above (which vaults name a repo). Three different questions that used to be
    /// answerable only as one, which is how a panel enables a control for a tool that is
    /// not installed.
    restic_installed: bool,
    /// Whether the text inside a PDF can be read out and made searchable.
    pdf_text: bool,
    restic_password_set: bool,
    /// The directory this installation puts vaults in, or `null` when the user chooses their
    /// own. **Present on a phone, absent on a desktop** — and it is what tells the form
    /// whether to ask for a folder at all. See `vaults::vault_root`.
    vault_root: Option<String>,
    /// What happened when this build tried to give its statically-linked OpenSSL a CA trust
    /// store: a count, or the reason there is none. `null` on a desktop, which uses the
    /// system's store and never builds one.
    ///
    /// **Reported because the alternative was unreadable.** Android does not route Rust's
    /// stderr to logcat, so a startup diagnostic printed there is invisible — which is exactly
    /// how "the SSL certificate is invalid" stayed unexplained through two builds. Whether a
    /// trust store exists is the first question to ask when a remote will not verify, and the
    /// app is the only thing in a position to answer it.
    ca_bundle: Option<String>,
    /// Which OS this build is running on — `std::env::consts::OS`, so `"linux"`, `"macos"`,
    /// `"windows"`, `"android"` or `"ios"`.
    ///
    /// **A fact, deliberately, and not the policy that reads it.** The surface that needs this is
    /// the sideload notice: an iOS build of formicaria is signed with the user's own Apple ID and
    /// stops opening about seven days later (`decisions.md#track-m`, *iOS ships as an unsigned
    /// IPA*). A field called `sideloaded` would bake that route into the wire contract and be
    /// wrong the day the route changes; the OS name will still be true. The UI decides what a
    /// platform means.
    platform: &'static str,
}

/// An `FM_*` override actually in effect. Only these are reported: they change where data
/// lives or how the server binds, which is exactly what a confused user needs to see. No
/// secret appears here — the restic password is reported as a bool and never by value.
#[derive(serde::Serialize)]
struct EnvVar {
    name: String,
    value: String,
}

#[derive(serde::Serialize)]
struct VaultInfo {
    name: String,
    /// The clock this vault's times are kept on (`Asia/Tokyo`, `+09:00`) — stated in its
    /// `vault.json`, else read from its first commit; `None` when it has neither. Shown in the
    /// agenda's time-zone label (`decisions.md` 2026-10-23).
    clock: Option<String>,
    /// For display, so two vaults both called `notes` are tellable apart.
    path: String,
    /// Index 0 — where every fresh capture lands. The UI has to be able to say so.
    default: bool,
    /// Attachments up to this many bytes travel with this vault's notes. `None` — the default —
    /// means none do, which is the two-tier split the backup design rests on.
    ///
    /// Read from the vault's own `vault.json` rather than from app settings, because it decides
    /// what enters **shared, permanent history**: a per-device value would let the loosest
    /// machine choose for every collaborator, and a pushed commit cannot be un-pushed.
    git_assets_max: Option<u64>,
    /// Whether sound and video travel too, under that limit (`vault.json`'s `git_sound`,
    /// `git_video`); off by default.
    git_sound: bool,
    git_video: bool,
    /// **What to show instead of `name`** — the repository this vault is a clone of, when it has a
    /// remote: `…/formicarium-vault.git` → `formicarium-vault`. `None` for a vault with no remote,
    /// which keeps its local name.
    ///
    /// This vault's snapshot repository, straight from its config entry — **no cost at all**, which
    /// is why it belongs on the cheap shape. It was reported twice instead: as `VaultStatus`'s
    /// `restic_repo` on the slow network command, and again as `Config`'s separate `restic` list,
    /// which the settings screen then had to join back against the vaults by name. One fact, one
    /// producer.
    pub restic_repo: Option<String>,
    /// **Display only; `name` remains the identity.** A vault's name is not a label — it is the write
    /// routing key (`MultiStore::route`), the argument seventeen dispatch arms take, and the key
    /// behind the UI's persisted view preferences (`hiddenVaults`, `fm-board-order`,
    /// `fm-card-order`). Renaming a vault to match its remote would silently reset every one of those
    /// and break any command already in flight. So identity stays local and stable; only the label
    /// follows the remote. Same split as `authorKey`/label for contributors (`decisions.md#ui`).
    ///
    /// Why bother: the same repo cloned on two devices can carry two different local names — the
    /// user's laptop and phone did — so one *audience* looked like two different vaults depending on
    /// which screen you were on. The remote is the thing both devices agree about.
    label: Option<String>,
    /// The committer this vault signs with, or `None` when git has never been told who you are.
    ///
    /// **Here rather than in `backup_status`, and that placement is the whole point.** The welcome
    /// screen gates on "does this person have an identity yet", which has to be answered on the
    /// path that renders the app — and `backup_status` runs a network `git ls-remote` per vault,
    /// the slowest command in the product. A first-run screen that waits on it is a first-run
    /// screen that waits on the network. This list already spawns git locally for `label`, so the
    /// answer costs one more local `git config` read beside a call that was happening anyway.
    identity: Option<fm_core::git::Identity>,
    /// **What may be done with this vault's review record** — collected locally, and published.
    ///
    /// Rides here for the same reason `identity` does: this list already reads the vault's
    /// descriptor for `git_assets_max`, so the answer costs nothing extra, and the alternative is a
    /// second command whose only job is to read one file.
    supervision: Supervision,
}

/// The wire shape of [`fm_core::descriptor::Supervision`] — two independent answers, never one
/// combined flag. Collapsing them is precisely the mistake that froze the only comparable open
/// corpus: its contributors had agreed to collection, and that was read as agreement to publish.
#[derive(serde::Serialize)]
struct Supervision {
    collect: bool,
    publish: bool,
}

/// What the create-vault form needs: the filesystem facts, plus the ones only the vault
/// **What this machine can do, asked in one place.**
///
/// `git`, `restic` and "is the restic password held" were each probed by three different commands —
/// `ping`, `config` and `backup_status` — and `restic` was even exposed under two names
/// (`restic` and `restic_installed`). Three probes of one fact are three chances to answer
/// differently, and `mock.contract.test.ts` exists because two of them already did.
///
/// Deliberately not cached: `vcs::available()` is a `OnceLock` already, and restic can be installed
/// or a password set while the app runs — a stale "no restic here" would be a worse answer than a
/// cheap one.
struct Capabilities {
    git: bool,
    restic: bool,
    restic_password: bool,
}

fn capabilities() -> Capabilities {
    Capabilities {
        git: vcs::available(),
        // Media backup is an optional *feature*: no restic, no feature — but the notebook is
        // untouched, and the panels have to be able to say which of those it is.
        restic: backup::available(),
        // One password for every repo. A per-vault password would have to live somewhere, and the
        // one place it must never live is the config file next to the paths.
        restic_password: crate::secrets::has_restic_password(),
    }
}

/// Whether this vault's snapshot tier will actually run — **the three conditions together**.
///
/// Written out five times before this: here, in `backup_latest`'s reason ladder, in `run_backup`,
/// in `restore_vault`, and again in the browser. `restic_ready` is the cautionary tale two other
/// comments in this file already cite — it once meant "configured" rather than "will work", and a
/// button enabled and then failed.
fn restic_ready(cap: &Capabilities, repo: Option<&String>) -> bool {
    cap.restic && repo.is_some() && cap.restic_password
}

/// A vault folder sitting in the managed root that is **not** in the vault list — something to
/// take back with one tap instead of a name typed from memory.
///
/// **Why this exists.** Removing a vault only unregisters it; the notes stay on disk, and every
/// message says so. But *coming back* meant creating a vault whose name slugged to the same folder
/// — and on a phone the name **is** the address (`resolve_path`), while the app shows labels rather
/// than names everywhere else. So the one identity a person needed to recover was the one the UI
/// had stopped showing them. The owner removed the wrong of two vaults on 2026-09-08 and had no way
/// back from the screen they were on.
///
/// `notes` is the count of Markdown files, so the list can say which folder is the one with the
/// work in it — the question actually being asked is never "which slug" but "which one is mine".
#[derive(serde::Serialize)]
struct Recoverable {
    /// The folder name, which is also what to call the vault to land back on it.
    name: String,
    path: String,
    notes: usize,
}

/// Every vault-shaped folder in the managed root that nothing in the list points at.
///
/// **Only where there is a managed root**, which is the phone and iOS — a desktop puts vaults
/// wherever it likes and has a file picker, so there is no closed set to offer. Empty is the honest
/// answer there, not an error.
///
/// **Vault-shaped means it has a `notes/` directory.** Deliberately not "is a git repo" (a fresh
/// vault has no commits) and not "has a `vault.json`" (that is optional). Anything else in the root
/// is not ours to offer.
fn recoverable_vaults(g: &Vaults) -> Vec<Recoverable> {
    let Some(root) = vaults::vault_root() else { return Vec::new() };
    let taken: Vec<PathBuf> = g.configs().iter().map(|c| vaults::absolute(&c.path)).collect();
    let mut out: Vec<Recoverable> = std::fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        // **The descriptor's notes directory, not `notes/`.** A vault may put its notes anywhere
        // (`vault.json`'s `notes:`), and hardcoding the default made such a vault invisible here —
        // neither detected nor counted, so the one screen that offers a vault back would silently
        // not offer it. Same rule `inspect_path` and `forget_vault` use.
        .filter(|p| fm_core::descriptor::notes_dir_of(p).is_dir())
        .filter(|p| !taken.contains(&vaults::absolute(p)))
        .filter_map(|p| {
            let name = p.file_name()?.to_str()?.to_string();
            let notes = fm_core::descriptor::note_count(&p);
            Some(Recoverable { name, path: p.to_string_lossy().into_owned(), notes })
        })
        .collect();
    // Most notes first: the one someone is looking for is almost always the biggest.
    out.sort_by(|a, b| b.notes.cmp(&a.notes).then_with(|| a.name.cmp(&b.name)));
    out
}

/// list can answer, plus **the verdict**.
///
/// `ok` is computed here and not in Svelte on purpose. Duplicating the policy in the
/// browser is how you get a button that enables and then fails — which is exactly what
/// `restic_ready` did when it meant "configured" rather than "will work".
#[derive(serde::Serialize)]
struct PathCheck {
    #[serde(flatten)]
    facts: commands::PathFacts,
    name_ok: bool,
    name_taken: bool,
    path_taken: bool,
    /// The vault this path nests inside, or that nests inside it. Two `FileStore`s over
    /// one tree means one note in two audiences, indexed twice — the boundary the whole
    /// `MultiStore` design exists to make un-crossable.
    overlaps: Option<String>,
    /// Whether the vault list can be written at all. False → creating anything would be a
    /// vault that vanishes on restart, so the form must not offer it.
    config_writable: bool,
    ok: bool,
}

/// **When each vault last saved anything**, in seconds since the epoch — `None` for a vault that
/// has never been committed.
///
/// Its own answer rather than a field on [`VaultStatus`], and the reason is the same one that put
/// `identity` on `VaultInfo` instead: `backup_status` runs a network `git ls-remote` per vault and
/// is polled on a slow timer, in production only. This is one local `git log -1` and it feeds a
/// chip that has to be right the moment the app opens — on a phone, offline, on the device that
/// most needs to be told its notes have not gone anywhere in five weeks.
///
/// No threshold here. *When* silence becomes worth mentioning is a display policy — it belongs
/// beside the wording, in the UI, where it can be tested against the sentence it produces.
#[derive(serde::Serialize)]
struct LastCommit {
    vault: String,
    last_commit: Option<i64>,
    /// **When this vault's notes last left the device**, epoch seconds; `null` = never sent.
    ///
    /// Here, beside `last_commit`, and not on `backup_status` where the same fact used to live
    /// alone — because the two answer one question between them and only together. `last_commit`
    /// is *local* liveness, and the auto-commit loop is what keeps it perfect: a vault saving
    /// every five minutes and sending nothing for a week reads as maximally healthy on every
    /// always-visible surface the app had. On a user's vault (2026-09-08) the two clocks were
    /// six days and 125 changes apart, and nothing on screen could say so.
    ///
    /// **It costs no network.** `vcs::last_sent` and `vcs::unpushed` both read
    /// `refs/remotes/origin/<branch>`, which is on disk — the reason this belongs on the cheap,
    /// pollable arm rather than behind the `ls-remote` in `backup_status`. Exactly the argument
    /// this file already makes for putting `identity` on `VaultInfo`.
    last_sent: Option<i64>,
    /// How much has been saved here and never sent. `null` — not `0` — when there is nothing to
    /// count against (no repo, no commits, never sent), which is a different sentence from "all
    /// sent" and must not be rendered as one.
    unsent: Option<u32>,
}

/// One vault's git standing. **Per vault, not per app** — one vault is one repo, one
/// remote, one collaborator list, so every field here is singular *about that vault* and
/// there is no honest way to collapse them. A single "unpushed" number across a set of
/// vaults would be a number about nothing.
#[derive(serde::Serialize)]
struct VaultStatus {
    /// The audience. Doubles as the argument every git command takes back.
    name: String,
    /// Where this vault's notes push to (`origin`), or null when unset.
    remote: Option<String>,
    /// Commits made here but not on the remote; null when never pushed.
    unpushed: Option<u32>,
    /// Someone else has pushed work we don't have. Null when unknowable (no remote,
    /// never pushed, or offline — a sleeping laptop is not an error). One `ls-remote`,
    /// which moves no refs: knowing must not itself be the thing that puts the vault
    /// in the state the ancestry guard has to survive.
    remote_moved: Option<bool>,
    /// Notes with conflict markers sitting in them, waiting for a human.
    conflicts: Vec<String>,
    /// This vault's media could actually be backed up **right now**: restic is installed,
    /// this vault has a repo, and a password is set. All three, because "ready"
    /// must mean "will work" — gating on configuration alone offers a checkbox that ticks
    /// and then fails on a machine with no restic.
    restic_ready: bool,
    /// **How many attachments this vault will put in the next commit, and how many bytes.**
    ///
    /// Here rather than on the cheap arm because it answers this arm's own question — *what will
    /// pressing Back up actually do* — and because it is the only surface a phone has. The walk
    /// selects every blob at or under `git_assets_max`, not a diff against what the remote holds,
    /// so a device that has been accumulating photos and has never sent one stages the whole
    /// backlog the first time it can. That is what happened on 2026-09-09: the libgit2 backend
    /// gained blob staging, the first push carried months of photos in one pack, and it died with
    /// a broken pipe — twice — with nothing on screen able to say whether five megabytes were
    /// pending or five hundred.
    assets_pending: u32,
    assets_pending_bytes: u64,
}

/// What each backup tier can do right now, per vault. fm-core stays free of environment
/// and configuration concerns, so the env-derived half is assembled here.
///
/// **Both tiers are per vault.** Git was always: one vault, one repo, one remote. And
/// restic is too, for the same shape of reason — a restic repo *is* per repository, so
/// backing up a set of vaults means a repo each. There is no app-wide media destination
/// to report, which is why there is no field here for one.
#[derive(serde::Serialize)]
struct BackupStatus {
    /// Every vault, in configured order; the first is the default. A single-vault
    /// install is a list of one, so the panel needs no separate shape for it.
    vaults: Vec<VaultStatus>,
    /// Whether this machine has git. Without it every vault below reports `remote: null,
    /// identity: null` — which is indistinguishable from "not set up yet", and would have
    /// the panel invite you to type a remote into a tier that cannot run. Per machine, not
    /// per vault: git is either installed or it isn't.
    git: bool,
    /// Whether this machine has restic. Per machine for the same reason as `git`. Split
    /// from `restic_ready` on purpose: "no restic installed" and "restic installed but this
    /// vault has no repo" are different sentences to say to someone.
    restic: bool,
    /// Whether this machine holds the restic password. **Per machine, like the tool itself** —
    /// one password unlocks every repository here, because a per-vault one would only multiply
    /// the places a secret lives.
    ///
    /// A bool and never the value: nothing downstream needs the password, so no shape here can
    /// leak it. It is the third of the three conditions `restic_ready` folds together, reported
    /// separately so the panel can name *which* one is missing instead of greying a row out.
    restic_password_set: bool,
}

/// When a vault's media was last snapshotted, and what that snapshot covered.
///
/// **Its own command, not a field on [`VaultStatus`].** `backup_status` is polled every 45 s and
/// already shells out per vault; asking restic for the latest snapshot costs another spawn each
/// time, and a `restic snapshots` against a network repo is a round trip. So the one fact a person
/// actually wants from a backup panel — *when did this last work* — is fetched when a human is
/// looking at it, not on a timer.
#[derive(serde::Serialize)]
struct LatestBackup {
    /// The vault this is about, echoed back so a caller can key several answers.
    vault: String,
    /// Restic's short snapshot id, or null when the repo has no `fm`-tagged snapshot yet.
    /// **Null is not an error**: a freshly configured repo has never been written to, and saying
    /// "never" is the useful answer rather than a failure.
    id: Option<String>,
    /// When it was taken, in restic's own words — an RFC 3339 stamp. Null with `id`.
    time: Option<String>,
    /// The **source** paths it recorded, absolute on whatever machine took it. Worth reporting
    /// because a snapshot taken on another device names that device's paths, and a restore that
    /// silently used them is the failure this makes visible before it happens.
    paths: Vec<String>,
    /// Why there is no answer, when there is none to be had — no restic, no repo, no password.
    /// Distinguished from `id: null` on purpose: *"never backed up"* and *"this machine cannot
    /// tell you"* are different sentences to put in front of someone.
    unavailable: Option<String>,
}

/// What a `backup` run put in the repository.
///
/// **The command used to answer nothing at all.** A snapshot taken thirty seconds ago told the
/// app only that it had happened, so the panel printed the same fixed phrase — *"notes and
/// attachments"* — over every vault, including the ones that have no attachments yet, and a
/// person watching a backup they cannot see had no way to tell a full snapshot from an empty
/// one. This is `outstanding.md` §2.10's last residue, and it is the level below *"last backed
/// up at"*: that says **when**, this says **what**.
#[derive(serde::Serialize)]
struct BackupRun {
    /// The vault this is about, echoed back as [`LatestBackup`] does — the panel runs this per
    /// vault and writes one line each.
    vault: String,
    /// The notes directory that went in, by name (`notes`, or whatever `vault.json` calls it).
    /// Null for a vault that has none yet.
    notes_dir: Option<String>,
    /// Whether `blobs/` existed and went in.
    blobs: bool,
    /// restic's account of the snapshot. **Null is "restic did not say", not "it was empty"** —
    /// the same distinction `backup_latest` draws between `id: null` and `unavailable`, and for
    /// the same reason: a zero a caller cannot tell from an unknown is worse than no number.
    contents: Option<SnapshotContents>,
}

/// Restic's own numbers for the snapshot it just wrote. Mirrors `fm_core::backup::Contents`.
#[derive(serde::Serialize)]
struct SnapshotContents {
    /// The short id, named the way `backup_latest` names it.
    id: String,
    files_new: u64,
    files_changed: u64,
    files_unmodified: u64,
    /// Bytes read out of the vault.
    bytes_processed: u64,
    /// Bytes the repository grew by — usually a fraction of the above, which is deduplication
    /// doing the work this tier exists for.
    bytes_added: u64,
}

/// The read behind *"last backed up at"*.
///
/// `fm_core::backup::latest()` has returned the newest `fm`-tagged snapshot since the tier was
/// built, and until now **no command exposed it** — so the fact could not be shown at any price.
fn backup_latest(app: &App, scope: &Scope, vault: &str) -> Result<LatestBackup, String> {
    let v = app.lock()?.config(scope, vault)?;
    let unavailable = |why: &str| LatestBackup {
        vault: v.name.clone(),
        id: None,
        time: None,
        paths: Vec::new(),
        unavailable: Some(why.to_string()),
    };
    if !backup::available() {
        return Ok(unavailable(
            "restic is not installed on this machine, so it cannot say when this vault was last \
             backed up",
        ));
    }
    let Some(repo) = v.restic.clone() else {
        return Ok(unavailable(
            "this vault has no media-backup repository configured, so there is nothing to ask",
        ));
    };
    let Some(password) = crate::secrets::restic_password() else {
        return Ok(unavailable(
            "no restic password is set on this machine, so the repository cannot be opened",
        ));
    };
    // A failure here is reported, not raised: an unreachable repo is an ordinary Tuesday for a
    // backup destination on another machine, and a panel that throws on it tells the user less
    // than one that says which repo it could not reach.
    match backup::latest(Path::new(&repo), &password) {
        Ok(Some(snap)) => Ok(LatestBackup {
            vault: v.name.clone(),
            id: Some(snap.id),
            time: Some(snap.time),
            paths: snap.paths.iter().map(|p| p.display().to_string()).collect(),
            unavailable: None,
        }),
        // The repo opened and holds no `fm`-tagged snapshot. **"Never" is an answer**, and it is
        // the one that should worry somebody, so it is not folded into `unavailable`.
        Ok(None) => Ok(LatestBackup {
            vault: v.name.clone(),
            id: None,
            time: None,
            paths: Vec::new(),
            unavailable: None,
        }),
        Err(e) => Ok(unavailable(&format!("could not read {repo}: {e}"))),
    }
}

fn backup_status(app: &App, scope: &Scope) -> Result<BackupStatus, String> {
    let cap = capabilities();
    // Clone the configs out and **drop the guard** before any of this: every entry below
    // shells out per vault, including `remote_moved`'s network `ls-remote`. Holding the
    // lock across that would stall every `ping`, and with it the local poll, for a
    // round trip to GitHub. (Not the shutdown watchdog, despite what this comment used to
    // claim: a transport refreshes liveness *before* dispatch, and the watchdog reads only
    // that — so a slow command cannot make the app quit under you.)
    let vaults = app.lock()?.configs();
    // **Scoped, like `list_vaults` and for a stronger reason.** That one is filtered because a
    // vault's *name* discloses; this carries the name plus the remote URL, the committer's name and
    // email, the unpushed count and the conflicted paths. Reaching `configs()` unfiltered is the
    // exact rot `scoped_dispatch.rs` warns about — a read path that goes to the vault list instead
    // of through the scope leaves every `Scoped` mechanism test passing and still leaks. Its own
    // sibling, `backup_latest`, has always taken the scope.
    let vaults = vaults
        .iter()
        .filter(|v| scope.allows(&v.name))
        .map(|v| {
            let assets = fm_core::blob::eligible_assets(&v.path).unwrap_or((0, 0));
            VaultStatus {
                name: v.name.clone(),
                remote: vcs::remote(&v.path).unwrap_or(None),
                unpushed: vcs::unpushed(&v.path).unwrap_or(None),
                remote_moved: vcs::remote_moved(&v.path).unwrap_or(None),
                conflicts: vcs::conflicts(&v.path).unwrap_or_default(),
                restic_ready: restic_ready(&cap, v.restic.as_ref()),
                // Local: a directory walk and a `stat` each, and empty unless the vault opted in.
                assets_pending: assets.0,
                assets_pending_bytes: assets.1,
            }
        })
        .collect();
    Ok(BackupStatus {
        vaults,
        git: cap.git,
        restic: cap.restic,
        restic_password_set: cap.restic_password,
    })
}

/// Ingest bytes into a vault **without holding the vault lock across the subprocesses**.
///
/// `fm_core::ingest` shells out twice per file — `pdftotext` for the searchable text and
/// `vipsthumbnail` for the preview — and both used to run with the global guard held. A bulk
/// import therefore froze every tab, every pane and the phone's whole UI for as long as it took;
/// the estimate on the record is 25–40 minutes for 5,000 PDFs. `papers-plan.md` B5 named it, and
/// `ingest_finish` (added 2026-09-04 for chunked ingest) inherited it — which is the worse half,
/// since that path exists precisely for large, slow files.
///
/// The shape is `run_import`'s, and so is the rule it turns on: **re-resolve the vault after
/// re-taking the guard.** The work between can take minutes, and if the vault was forgotten or
/// moved meanwhile, writing the note to the path we remember would put it somewhere nothing is
/// watching. The blobs are already in the old path either way, so the refusal says where they are.
fn ingest_unlocked(
    app: &App,
    scope: &Scope,
    vault: &str,
    filename: &str,
    from: IngestSource<'_>,
) -> Result<crate::dto::ObjectMeta, String> {
    // Resolve, then drop the guard: everything below spawns processes.
    let cfg = app.lock()?.config(scope, vault)?;

    let ing = match from {
        IngestSource::Bytes(body) => fm_core::ingest::ingest_bytes(&cfg.path, filename, body),
        IngestSource::Session(session) => {
            let part =
                fm_core::chunked::assembled(&cfg.path, session).map_err(|e| e.to_string())?;
            fm_core::ingest_file_named(&cfg.path, &part, filename)
        }
    }
    .map_err(|e| e.to_string())?;
    // Best-effort, exactly as `asset_note` treats it — and this is the second subprocess. Doing it
    // here rather than leaving it to `asset_note` is the whole point; `ingest::thumbnail` returns
    // early when the file already exists, so the call inside `asset_note` costs a `stat`.
    let _ = fm_core::ingest::thumbnail(&cfg.path, &ing.hash);

    let mut g = app.lock()?;
    let now = g.config(scope, vault)?;
    if now.path != cfg.path {
        return Err(format!(
            "'{}' moved while the file was being read, so no note was written for it. The bytes \
             are already stored in {}.",
            cfg.name,
            cfg.path.display()
        ));
    }
    let (path, name) = (now.path.clone(), now.name.clone());
    let meta =
        commands::asset_note(&mut g.store(scope), &path, &name, &ing).map_err(|e| e.to_string())?;
    drop(g);

    if let IngestSource::Session(session) = from {
        // Only on success: a failed ingest leaves the slices where they are so the finish can be
        // retried without re-uploading, and the boot sweep collects them if nobody does.
        let _ = fm_core::chunked::discard(&cfg.path, session);
    }
    Ok(meta)
}

/// Where the bytes for an ingest come from — in memory, or already assembled on disk.
#[derive(Clone, Copy)]
enum IngestSource<'a> {
    Bytes(&'a [u8]),
    Session(&'a str),
}

/// The media tier, for **one** vault — snapshot it into *its own* restic repo.
///
/// Per vault because a restic repo is per repository: there is no single destination
/// that could hold a set of vaults, so each one either has a repo of its own or has
/// nowhere for its media to go. A vault without one is not an error and must not be
/// silently folded into someone else's repo — the caller is told, by name, that this
/// vault's media stayed put. Refusing to say so is the overstatement this whole panel
/// exists to prevent.
fn run_backup(app: &App, scope: &Scope, vault: &str) -> Result<BackupRun, String> {
    // Owned, and the guard dropped: restic can take minutes, and nothing else may write
    // notes meanwhile — but everything else may read them.
    let v = app.lock()?.config(scope, vault)?;
    let repo = v.restic.as_ref().ok_or_else(|| {
        format!("no restic repo configured for '{}' — its media has nowhere to go", v.name)
    })?;
    let password = crate::secrets::restic_password().ok_or_else(|| {
        "this vault has a media-backup repo but no password, so nothing can be written to it — \
         set one in Backup settings"
            .to_string()
    })?;
    let done = backup::backup(&v.path, Path::new(repo), &password)
        .map_err(|e| format!("backing up '{}': {e}", v.name))?;
    Ok(BackupRun {
        vault: v.name.clone(),
        notes_dir: done.notes_dir,
        blobs: done.blobs,
        contents: done.contents.map(|c| SnapshotContents {
            id: c.id,
            files_new: c.files_new,
            files_changed: c.files_changed,
            files_unmodified: c.files_unmodified,
            bytes_processed: c.bytes_processed,
            bytes_added: c.bytes_added,
        }),
    })
}

/// Everything the form needs to decide, and the verdict itself.
///
/// Takes the vault list rather than reading it, so `create_vault` can re-run the identical
/// check **under the same guard** it then mutates — otherwise two concurrent creates both
/// pass a check and both win.
fn check_path(
    v: &Vaults,
    scope: &Scope,
    config: Option<&Path>,
    config_writable: bool,
    name: &str,
    path: &str,
) -> PathCheck {
    // **The caller's vaults, not the machine's.** `name_taken`, `path_taken` and above all
    // `overlaps` — which returns a *name* — answer "does this already exist?" from the vault list,
    // and the new-vault form is exactly where a paired device would go looking for one it was not
    // granted. Same rule as `list_vaults`: an unknown vault and an out-of-scope vault must be
    // indistinguishable, or the refusal is itself the disclosure.
    let mine: Vec<&VaultConfig> = v.list.iter().filter(|e| scope.allows(&e.name)).collect();
    let path = PathBuf::from(vaults::expand_home(path));
    let facts = commands::inspect_path(&path);

    // A label, never joined onto a filesystem path, so it stays maximally permissive:
    // `Lab — Ravi's group` must work. Refuse only what actually breaks — empty (an empty
    // name already *means* "the default", so it would make the default unaddressable) and
    // control characters (which would make a JSON entry unreadable to the human who has to
    // fix it).
    let name_ok = !name.trim().is_empty() && !name.chars().any(char::is_control);
    let name_taken = mine.iter().any(|e| e.name == name);

    // Canonical, because `~/notes` and `/home/you/notes/../notes` are the same directory
    // and only one of them may be a vault.
    let me = vaults::absolute(&path);
    let path_taken = mine.iter().any(|e| vaults::absolute(&e.path) == me);
    let overlaps = mine
        .iter()
        .find(|e| {
            let theirs = vaults::absolute(&e.path);
            theirs != me && (me.starts_with(&theirs) || theirs.starts_with(&me))
        })
        .map(|e| e.name.clone());

    let ok = name_ok
        && !name_taken
        && !path_taken
        && overlaps.is_none()
        && !facts.not_a_directory
        && facts.writable
        && config_writable
        && config.is_some();

    PathCheck { facts, name_ok, name_taken, path_taken, overlaps, config_writable, ok }
}

/// Create a vault, register it, and make it live — no restart.
///
/// **The invariant: nothing is registered in memory until `vaults.json` on disk says the
/// same thing.** Reverse the order and a failed config write leaves an in-memory vault
/// that vanishes on the next start *while the user is capturing notes into it*, which is
/// note loss. So the config write is the commit point, and everything before it is
/// recoverable by trying again.
///
/// Deliberately does **not** call `git::ensure_repo`: `commit_all` already does, on the
/// first auto-commit, gated by `ping.git`. Doing it here would buy an empty `.git` five
/// seconds early — and if the path sits inside a repo the user owns, `ensure_repo` probes
/// only `<path>/.git`, finds none, and `git init`s a **nested repo shadowing theirs**.
fn create_vault(
    app: &App,
    scope: &Scope,
    name: &str,
    path: &str,
) -> Result<Vec<VaultInfo>, String> {
    let mut g = app.lock()?;

    // Re-run the check under the guard. The UI already ran it, but this is TOCTOU
    // territory and curl is a supported client.
    let check = check_path(&g, scope, app.config.as_deref(), app.config_writable, name, path);
    if !check.ok {
        return Err(refusal(&check, name));
    }
    let config = app.config.clone().ok_or(
        "there is nowhere to save the vault list on this machine — set FM_VAULTS".to_string(),
    )?;
    let path = PathBuf::from(vaults::expand_home(path));

    // The directories. `blobs/` and `derived/` eagerly, which needs no git and costs
    // nothing (git cannot track an empty directory anyway) — it just means the ignore
    // lines `ensure_repo` writes on the first commit refer to something the user can see.
    for d in [&path, &path.join("blobs"), &path.join("derived")] {
        std::fs::create_dir_all(d).map_err(|e| format!("could not create {}: {e}", d.display()))?;
    }
    // A notebook this person has just made starts with the tutorials on its shelf — only when it
    // holds no note yet (`tutorials::write_into`). Best effort: a notebook without them still works.
    let _ = crate::tutorials::write_into(&path);

    // Open it. On failure we leave the directory alone — it may have pre-existed, and this
    // codebase does not delete user data on a failure path.
    let store = fm_core::FileStore::named(&path, name).map_err(|e| {
        format!(
            "created the directory at {}, but could not open it as a vault: {e} \
             — nothing was configured",
            path.display()
        )
    })?;

    // The commit point.
    let cfg = VaultConfig { name: name.to_string(), path: path.clone(), restic: None };
    let mut list = g.configs();
    list.push(cfg.clone());
    vaults::save(&list, &config).map_err(|e| {
        format!(
            "the vault directory at {} was created, but the vault list could not be \
             saved: {e} — it is not configured. Nothing was lost; fix that and create it again.",
            path.display()
        )
    })?;

    g.add(cfg, store);
    Ok(scoped_infos(&g, scope))
}

// ── importing another app's notes ───────────────────────────────────────────────

/// The preview, and **the whole verdict** — source *and* destination in one `ok`.
///
/// Both halves are here for the reason `check_path`'s own comment gives: "duplicating the policy
/// in the browser is how you get a button that enables and then fails". Answering only "is this a
/// Logseq graph?" and leaving the panel to AND that with a separate `check_path` would be exactly
/// the second opinion that rule forbids — so this asks both questions and returns one answer.
#[derive(serde::Serialize)]
struct ImportCheck {
    /// `logseq` / `obsidian`, or absent when the folder is neither.
    format: Option<String>,
    label: Option<String>,
    pages: usize,
    journals: usize,
    attachments: usize,
    #[serde(rename = "attachmentBytes")]
    attachment_bytes: u64,
    #[serde(rename = "leftBehind")]
    left_behind: Vec<commands::LeftBehind>,
    /// One sentence, the most disqualifying first — a list of every complaint at once is how a
    /// user fixes one thing and gets a different refusal. `None` means it can be imported.
    problem: Option<String>,
    ok: bool,
    /// The attachments by kind, largest first — what the person chooses to leave out from.
    kinds: Vec<AttachmentKind>,
    drawings: usize,
    /// Vaults that already hold most of this graph's pages from an earlier import.
    previous: Vec<commands::PreviousImport>,
}

#[derive(serde::Serialize)]
struct AttachmentKind {
    kind: String,
    count: usize,
    bytes: u64,
}

/// `run_import`'s arguments as importer options: `stubs`, `replace`, and the attachment rules —
/// `maxMb` (a number, or absent for no limit) and `skipKinds` (extensions).
fn import_options(args: &Value) -> fm_core::import::Options {
    let flag = |k: &str| args.get(k).and_then(Value::as_bool).unwrap_or(false);
    fm_core::import::Options {
        create_stubs: flag("stubs"),
        replace: flag("replace"),
        attachments: fm_core::import::AttachmentRules {
            max_bytes: args
                .get("maxMb")
                .and_then(Value::as_f64)
                .filter(|mb| *mb > 0.0)
                .map(|mb| (mb * 1_000_000.0) as u64),
            skip_kinds: args
                .get("skipKinds")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(|k| k.trim_start_matches('.').to_ascii_lowercase())
                        .collect()
                })
                .unwrap_or_default(),
        },
    }
}

/// Why the destination cannot receive an import, if it cannot.
fn destination_problem(
    g: &Vaults,
    app: &App,
    scope: &Scope,
    vault: &str,
    name: &str,
    path: &str,
) -> Option<String> {
    if !vault.is_empty() {
        // An existing vault: it has to be one this caller can actually see.
        return g.config(scope, vault).err();
    }
    let check = check_path(g, scope, app.config.as_deref(), app.config_writable, name, path);
    (!check.ok).then(|| refusal(&check, name))
}

fn import_check(source: &str, destination: Option<String>) -> (ImportCheck, HashSet<String>) {
    // The walk happens with the guard released — see the arm. A source path can be anything a
    // person typed, including `/`, so this must never run while holding the vault mutex.
    let source = PathBuf::from(vaults::expand_home(source));
    let scan = fm_core::import::scan(&source);
    let problem = scan.problems.first().cloned().or(destination);
    let ok = problem.is_none() && scan.ok();
    let keys: HashSet<String> = scan.keys.iter().cloned().collect();
    let check = ImportCheck {
        format: scan.format.map(|f| f.as_str().to_string()),
        label: scan.format.map(|f| f.label().to_string()),
        pages: scan.pages,
        journals: scan.journals,
        attachments: scan.attachments,
        attachment_bytes: scan.attachment_bytes,
        left_behind: scan
            .left_behind
            .into_iter()
            .map(|(kind, count)| commands::LeftBehind { kind, count })
            .collect(),
        problem,
        ok,
        kinds: scan
            .kinds
            .into_iter()
            .map(|(kind, count, bytes)| AttachmentKind { kind, count, bytes })
            .collect(),
        drawings: scan.drawings,
        previous: Vec::new(),
    };
    (check, keys)
}

/// Convert a Logseq graph or an Obsidian vault into notes.
///
/// # Where the lock is, and why it is there and not elsewhere
///
/// Converting walks a directory, hashes every attachment and runs `pdftotext` over every PDF.
/// `papers-plan.md` B5 records what happens when that kind of work runs under the app's mutex:
/// *"Bulk ingest holds the global app lock across two subprocess spawns per file … A 5,000-PDF
/// import freezes every tab for 25–40 minutes."* So the guard is taken three times, briefly, and
/// **released across the conversion** — the pattern `adding-features.md` states: "clone what you
/// need out and drop the guard first".
///
/// The window that buys is real, so the destination is **re-resolved** after it. In between,
/// another client can forget the vault or a second import can take the name.
fn run_import(
    app: &App,
    scope: &Scope,
    source: &str,
    vault: &str,
    name: &str,
    path: &str,
    opts: fm_core::import::Options,
) -> Result<commands::ImportReport, String> {
    let source = PathBuf::from(vaults::expand_home(source));

    if vault.is_empty() {
        return import_into_new_vault(app, scope, &source, name, path, opts);
    }

    // ── an existing vault ──────────────────────────────────────────────────────
    // What has already been imported here, in one pass. Under the guard because it reads the
    // store; it is a single scan, which is the point (see `existing_sources`).
    let (cfg, existing) = {
        let mut g = app.lock()?;
        let cfg = g.config(scope, vault)?;
        let st = g.store(scope);
        let existing = commands::existing_sources(&st, &cfg.name).map_err(err)?;
        (cfg, existing)
    };

    let converted = fm_core::import::convert(&source, &cfg.path, &existing, opts).map_err(err)?;

    let mut g = app.lock()?;
    // **Re-resolved, not reused.** The conversion above can take minutes; if the vault was
    // forgotten or moved in that time, writing to the path we remember would put notes somewhere
    // nothing is watching. The blobs are already in the old path either way — say so.
    let now = g.config(scope, vault)?;
    if now.path != cfg.path {
        return Err(format!(
            "'{vault}' moved while the import was running, so nothing was written to it. Any              attachments already copied are in {}.",
            cfg.path.display()
        ));
    }
    let mut report = {
        let mut st = g.store(scope);
        commands::write_import(&mut st, &now.path, &now.name, converted).map_err(err)?
    };
    record(&mut g, &now.name, &now.path, &mut report);
    Ok(report)
}

// ── a watch's activity files ─────────────────────────────────────────────────────────────────────

/// The vault, and what its training log already holds — under the guard, briefly.
fn fit_context(
    app: &App,
    scope: &Scope,
    vault: &str,
    zone: &fm_core::zone::Zone,
) -> Result<(VaultConfig, crate::watch::Existing), String> {
    let mut g = app.lock()?;
    let cfg = g.config(scope, vault)?;
    let st = g.store(scope);
    let existing = crate::watch::existing(&st, &cfg.name, zone).map_err(err)?;
    Ok((cfg, existing))
}

/// What importing a folder of watch files would write, what it refuses and what it would only
/// propose. Reads the folder with the guard released (a typed path can be anything); writes nothing.
fn fit_preview(
    app: &App,
    scope: &Scope,
    path: &str,
    vault: &str,
) -> Result<crate::watch::FitReport, String> {
    let zone = app_zone(app)?;
    let (cfg, existing) = fit_context(app, scope, vault, &zone)?;
    let source = crate::watch::scan(path);
    // No salt yet means no earlier import here: any salt answers the preview the same.
    let salt = match crate::watch::read_salt(&cfg.path) {
        Some(s) => s,
        None => crate::watch::new_salt()?,
    };
    let mut report = crate::watch::plan(&source, &salt, &zone, &existing).report;
    report.vault = cfg.name;
    Ok(report)
}

/// Import a folder of watch files: decode and keep the files' blobs with the guard released, then
/// write the notes and record them as **one** commit. Nothing new → nothing written, no commit.
fn import_fit(
    app: &App,
    scope: &Scope,
    path: &str,
    vault: &str,
) -> Result<crate::watch::FitReport, String> {
    let source = crate::watch::scan(path);
    if let Some(problem) = &source.problem {
        return Err(problem.clone());
    }
    import_fit_from(app, scope, vault, |_, salt, zone, existing| {
        crate::watch::plan(&source, salt, zone, existing)
    })
}

/// **The phone's route** (`decisions.md` 2026-11-20, *The phone takes watch files*): files shared to
/// the app or found in the folder the person granted, uploaded as chunked sessions
/// (`fm_core::chunked`) and imported here — the same notes, keys, refusals and single commit as
/// [`import_fit`], and **never through `ingest`**, which would write an asset note for each file. The
/// file itself is kept as the blob its entry names, as on a computer. Every session is discarded
/// afterwards, imported or not: the shell still holds the file and sends it again if asked.
fn import_fit_files(
    app: &App,
    scope: &Scope,
    files: &[(String, String)],
    vault: &str,
) -> Result<crate::watch::FitReport, String> {
    if files.is_empty() {
        return Err("No watch file was sent.".into());
    }
    let cfg = app.lock()?.config(scope, vault)?;
    let out = import_fit_from(app, scope, vault, |cfg, salt, zone, existing| {
        let read = files
            .iter()
            .map(|(session, name)| crate::watch::InFile {
                name: name.clone(),
                order: name.clone(),
                bytes: fm_core::chunked::assembled(&cfg.path, session)
                    .map_err(|e| e.to_string())
                    .and_then(|p| {
                        let len = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                        if len as usize > fm_core::fit::MAX_BYTES {
                            Err("it is larger than any watch's activity file".into())
                        } else {
                            std::fs::read(&p).map_err(|e| e.to_string())
                        }
                    }),
            })
            .collect();
        crate::watch::plan_files(read, None, salt, zone, existing)
    });
    for (session, _) in files {
        let _ = fm_core::chunked::discard(&cfg.path, session);
    }
    out
}

/// What both routes share once they know how to read their files: the salt, the plan, the blobs,
/// then the notes and one commit under the guard.
fn import_fit_from(
    app: &App,
    scope: &Scope,
    vault: &str,
    plan_with: impl FnOnce(
        &VaultConfig,
        &[u8],
        &fm_core::zone::Zone,
        &crate::watch::Existing,
    ) -> crate::watch::Plan,
) -> Result<crate::watch::FitReport, String> {
    let zone = app_zone(app)?;
    let (cfg, existing) = fit_context(app, scope, vault, &zone)?;
    let (salt, fresh) = match crate::watch::read_salt(&cfg.path) {
        Some(s) => (s, false),
        None => (crate::watch::new_salt()?, true),
    };
    let plan = plan_with(&cfg, &salt, &zone, &existing);
    let mut report = plan.report;
    report.vault = cfg.name.clone();
    if plan.planned.is_empty() {
        return Ok(report);
    }
    // The files themselves, kept as blobs the notes name — content-addressed, so a second copy of
    // the same bytes writes nothing, and safe without the guard.
    let blobs = fm_core::blob::BlobStore::new(&cfg.path);
    for p in &plan.planned {
        if let Err(e) = blobs.put_bytes(&p.blob) {
            report.warnings.push(format!("a watch file could not be kept beside its entry ({e})"));
        }
    }
    let salt_path = if fresh { Some(crate::watch::write_salt(&cfg.path, &salt)?) } else { None };

    let mut g = app.lock()?;
    let now = g.config(scope, vault)?;
    if now.path != cfg.path {
        return Err(format!(
            "'{}' moved while the files were read, so nothing was written to it.",
            now.name
        ));
    }
    {
        let mut st = g.store(scope);
        // **Re-asked under the guard**: another import of the same folder may have landed while
        // this one read the files. A file whose key is now there is left out, not written twice.
        let again = crate::watch::existing(&st, &now.name, &zone).map_err(err)?;
        let planned: Vec<_> = plan
            .planned
            .into_iter()
            .filter(|p| {
                let key = p.notes[0].get(fm_core::import::SOURCE_KEY);
                !matches!(key, fm_model::PropertyValue::Text(k) if again.by_key.contains_key(&k))
            })
            .collect();
        crate::watch::write(&mut st, &now.name, planned, &mut report);
    }
    if report.written > 0 && vcs::available() {
        let mut paths = g.all.written(&now.name);
        paths.extend(salt_path);
        let message = format!(
            "import: {} activities and {} sets from a watch",
            report.activities, report.sets
        );
        match vcs::commit_all(&now.path, &message, &paths) {
            Ok(true) => {
                g.all.clear_written(&now.name);
                report.recorded = true;
            }
            Ok(false) => {}
            Err(e) => report.warnings.push(format!(
                "the entries are all in the vault, but they could not be recorded in one step ({e}) \
                 — open Back up and record them there"
            )),
        }
    }
    Ok(report)
}

/// **A watch's session folded into the planned one it was** (Spec S.5), on the person's word: one
/// note per session, and the change recorded as one step when the vault keeps a history.
fn accept_match(
    app: &App,
    scope: &Scope,
    planned: &str,
    imported: &str,
) -> Result<crate::coach::Folded, String> {
    let mut g = app.lock()?;
    let mut folded =
        crate::coach::accept_match(&mut g.store(scope), planned, imported).map_err(err)?;
    let cfg = g.config(scope, &folded.vault)?;
    if vcs::available() {
        let paths = g.all.written(&cfg.name);
        if let Ok(true) = vcs::commit_all(
            &cfg.path,
            "coach: a watch's session kept as the planned one it was",
            &paths,
        ) {
            g.all.clear_written(&cfg.name);
            folded.recorded = true;
        }
    }
    Ok(folded)
}

/// Import into a vault that does not exist yet — a fourth way one comes into being, beside
/// create, clone and restore. Same ordering as [`create_vault`], with the conversion moved
/// outside the guard.
fn import_into_new_vault(
    app: &App,
    scope: &Scope,
    source: &Path,
    name: &str,
    path: &str,
    opts: fm_core::import::Options,
) -> Result<commands::ImportReport, String> {
    // 1. Validate and make the directory, under the guard.
    let (mut store, path, config) = {
        let g = app.lock()?;
        let check = check_path(&g, scope, app.config.as_deref(), app.config_writable, name, path);
        if !check.ok {
            return Err(refusal(&check, name));
        }
        let config = app.config.clone().ok_or(
            "there is nowhere to save the vault list on this machine — set FM_VAULTS".to_string(),
        )?;
        let path = PathBuf::from(vaults::expand_home(path));
        for d in [&path, &path.join("blobs"), &path.join("derived")] {
            std::fs::create_dir_all(d)
                .map_err(|e| format!("could not create {}: {e}", d.display()))?;
        }
        // Deliberately no `acquire::naturalise`: nothing *arrived* here. Its own contract is
        // "only ever call this on something that just arrived", and `create_vault` does not call
        // it either — the directory we just made has no foreign index and no sender's identity.
        let store = fm_core::FileStore::named(&path, name).map_err(|e| {
            format!(
                "created the directory at {}, but could not open it as a vault: {e}                  — nothing was configured",
                path.display()
            )
        })?;
        (store, path, config)
    };

    // 2. The long part, with the guard released and into a store nobody else can see yet.
    let converted = fm_core::import::convert(source, &path, &HashMap::new(), opts).map_err(err)?;
    let mut report = commands::write_import(&mut store, &path, name, converted).map_err(err)?;

    // 3. Register it. The name may have been taken while we were converting, so the check is
    //    re-run rather than assumed — and `vaults::save` is still the commit point: JSON before
    //    memory, so a failed write never leaves a vault that vanishes on restart.
    let mut g = app.lock()?;
    let check = check_path(
        &g,
        scope,
        app.config.as_deref(),
        app.config_writable,
        name,
        &path.to_string_lossy(),
    );
    if !check.ok {
        return Err(format!(
            "the notes were imported into {}, but the vault could not be registered: {}.              Nothing was lost — the folder is there; add it with New vault once that is fixed.",
            path.display(),
            refusal(&check, name)
        ));
    }
    let cfg = VaultConfig { name: name.to_string(), path: path.clone(), restic: None };
    let mut list = g.configs();
    list.push(cfg.clone());
    vaults::save(&list, &config).map_err(|e| {
        format!(
            "the notes were imported into {}, but the vault list could not be saved: {e}              — it is not configured. Nothing was lost; fix that and add it with New vault.",
            path.display()
        )
    })?;
    g.add(cfg, store);
    record(&mut g, name, &path, &mut report);
    Ok(report)
}

/// Put the whole import into history as **one** entry, which is what makes it undoable as one.
///
/// Failure here is not failure of the import: the notes are on disk and readable either way, so
/// this reports rather than returns an error. That matters at size — `commit_all` hands every
/// path to `git` in one argv, and a very large graph can exceed what the OS will accept.
fn record(g: &mut Vaults, name: &str, path: &Path, report: &mut commands::ImportReport) {
    if !vcs::available() {
        return;
    }
    let paths = g.all.written(name);
    let message = format!("import: {} notes from {}", report.notes, report.format);
    match vcs::commit_all(path, &message, &paths) {
        Ok(true) => {
            g.all.clear_written(name);
            report.recorded = true;
        }
        Ok(false) => {}
        Err(e) => report.warnings.push(format!(
            "the notes are all in the vault, but they could not be recorded in one step ({e}) —              open Back up and record them there"
        )),
    }
}

/// Unregister a vault: drop it from the live set and from `vaults.json`.
///
/// **It never deletes a file, and that is the whole safety argument.** "Forget" and "destroy" are
/// different verbs, and only one of them is reversible: a vault removed from the list can be added
/// back by pointing at the same directory, so the worst case of a mistaken click is retyping a path.
/// Deleting notes would make the worst case unbounded — and this codebase does not delete user data
/// on any path, including the ones the user asked for. The answer therefore *says* where the files
/// still are, so nobody is left wondering whether they went.
///
/// Removing the last vault is allowed. It lands on the first-run screen, which is the honest state
/// for a machine with no vaults, and `list_vaults` returning `[]` is exactly how the UI already
/// detects it.
fn forget_vault(app: &App, scope: &Scope, name: &str) -> Result<serde_json::Value, String> {
    if name.is_empty() {
        return Err("which vault? forget_vault needs a name".into());
    }
    let mut g = app.lock()?;
    // **Scoped, and this one is a write.** Every other leak closed on 2026-09-08 was a read; this
    // is a caller *removing* an audience it was never granted. An out-of-scope vault gives the same
    // "no vault named" as an unknown one, so the refusal cannot be used to probe for names.
    let cfg = g
        .configs()
        .into_iter()
        .filter(|c| scope.allows(&c.name))
        .find(|c| c.name == name)
        .ok_or_else(|| format!("no vault named '{name}'"))?;
    let config = app.config.clone().ok_or(
        "there is nowhere to save the vault list on this machine, so it cannot be changed"
            .to_string(),
    )?;
    // What is being left behind, counted *before* the vault leaves the live set — afterwards there
    // is nothing to ask. This is the number the UI shows so "removed" is never mistaken for "erased".
    let notes = fm_core::descriptor::note_count(&cfg.path);
    let remote = vcs::remote(&cfg.path).ok().flatten();

    // The list is saved **first**: if that fails, nothing has changed and the vault is still there,
    // which is the recoverable order. Dropping it from memory first would leave a running app whose
    // vault list disagrees with the file it will reload from.
    let remaining: Vec<VaultConfig> = g.configs().into_iter().filter(|c| c.name != name).collect();
    // **Two writers, in this order, and neither alone is enough.**
    //
    // `save` materialises: an `FM_VAULT`-only vault that is not in the file yet must be written
    // before the file has entries, because `load` prefers the file over `FM_VAULT` the moment it
    // does — the same reason `set_restic` documents for calling `save` first. It is given
    // `remaining`, so it cannot re-add the vault being forgotten.
    //
    // `forget` removes. `save` **cannot**: it appends only and skips names already on disk, so the
    // call below used to be the whole of this and removed nothing at all — the entry stayed in
    // `vaults.json` and the vault returned on the next start.
    vaults::save(&remaining, &config)
        .map_err(|e| format!("the vault list could not be saved: {e} — nothing was changed"))?;
    // **Not "nothing was changed"**: `save` above may already have materialised entries, so this
    // message must not inherit that claim. The vault is still usable either way — nothing here
    // touches its files.
    vaults::forget(name, &config).map_err(|e| {
        format!("'{name}' could not be removed from the vault list: {e} — it is still listed")
    })?;
    g.remove(name);
    Ok(serde_json::json!({
        "forgotten": name,
        "path": cfg.path.to_string_lossy(),
        "notes": notes,
        "remote": remote,
        "vaults": scoped_infos(&g, scope),
    }))
}

/// Where vault `name` would move to, if it may — the one rule `check_move_vault` and `move_vault`
/// share, so the form and the move can never disagree about what is allowed.
fn move_target(
    g: &Vaults,
    app: &App,
    scope: &Scope,
    name: &str,
    path: &str,
) -> Result<(VaultConfig, PathBuf), String> {
    if vaults::vault_root().is_some() {
        return Err("vaults on this device live in formicaria's own storage, so there is no \
                    folder to move one to"
            .into());
    }
    let cfg = g
        .configs()
        .into_iter()
        .filter(|c| scope.allows(&c.name))
        .find(|c| c.name == name)
        .ok_or_else(|| format!("no vault named '{name}'"))?;
    if app.config.is_none() || !app.config_writable {
        return Err("the vault list on disk isn't something we can safely write — fix it first, \
                    then try again"
            .into());
    }
    let raw = path.trim();
    if raw.is_empty() {
        return Err("type the folder to move it to".into());
    }
    let to = PathBuf::from(vaults::expand_home(raw));
    if !to.is_absolute() {
        return Err("give the whole path, starting with / — or ~ for your home folder".into());
    }
    let to = vaults::absolute(&to);
    let from = vaults::absolute(&cfg.path);
    if !from.is_dir() {
        return Err(format!(
            "its folder is not there ({}), so there is nothing to move — remove it from the list",
            from.display()
        ));
    }
    if to == from {
        return Err("it is already there".into());
    }
    if to.starts_with(&from) {
        return Err("a vault cannot be moved into a folder inside itself".into());
    }
    for other in g.configs().iter().filter(|c| c.name != name) {
        let o = vaults::absolute(&other.path);
        if to.starts_with(&o) || o.starts_with(&to) {
            return Err(format!(
                "that folder overlaps the '{}' vault ({}) — choose one apart from every vault",
                other.name,
                o.display()
            ));
        }
    }
    if to.exists() {
        if !to.is_dir() {
            return Err(format!("there is a file at {}, not a folder", to.display()));
        }
        let empty = std::fs::read_dir(&to).map(|mut d| d.next().is_none()).unwrap_or(false);
        if !empty {
            return Err(format!(
                "{} already has files in it — choose an empty or a new folder",
                to.display()
            ));
        }
    }
    Ok((cfg, to))
}

/// What moving a vault there would do, or why it cannot — asked as the folder is typed.
fn check_move_vault(
    app: &App,
    scope: &Scope,
    name: &str,
    path: &str,
) -> Result<serde_json::Value, String> {
    let found = {
        let g = app.lock()?;
        move_target(&g, app, scope, name, path)
    };
    Ok(match found {
        Ok((cfg, to)) => {
            // Counted with the guard released: a vault can be gigabytes of attachments.
            let (files, bytes) = fm_core::relocate::size(&cfg.path).unwrap_or((0, 0));
            serde_json::json!({ "ok": true, "problem": null, "from": cfg.path.to_string_lossy(),
                                "to": to.to_string_lossy(), "files": files, "bytes": bytes })
        }
        Err(problem) => serde_json::json!({ "ok": false, "problem": problem }),
    })
}

/// Move vault `name`'s folder to `path`, keeping its name, its place in the list and its settings
/// (`decisions.md#vault`, 2026-10-15).
///
/// **The order is the guarantee.** (1) The vault leaves the live set, so nothing writes to it while
/// its files move. (2) The files move: one `rename`, or a copy verified byte for byte
/// (`fm_core::relocate`) — on failure the original is untouched and reopened where it was. (3) Only
/// then does the vault list get the new path; if that cannot be saved the move is undone. (4) Only
/// then is the old folder of a copy removed. The guard is held only around (1) and (3), never
/// across a copy that may take minutes.
fn move_vault(
    app: &App,
    scope: &Scope,
    name: &str,
    path: &str,
) -> Result<serde_json::Value, String> {
    let (cfg, to, list) = {
        let mut g = app.lock()?;
        let (cfg, to) = move_target(&g, app, scope, name, path)?;
        let list = app.config.clone().ok_or("there is nowhere to save the vault list")?;
        // An `FM_VAULT`-only vault is written into the file first, as `forget_vault` does, so
        // `set_path` below has an entry to change. Only then: a list that already has it is not
        // rewritten for nothing.
        if !vaults::on_disk(name, &list) {
            vaults::save(&g.configs(), &list).map_err(|e| {
                format!("the vault list could not be saved: {e} — nothing was moved")
            })?;
        }
        g.detach(name);
        (cfg, to, list)
    };
    let from = cfg.path.clone();
    let reopen = |at: &Path| -> Result<(), String> {
        let store = fm_core::FileStore::named(at, name)
            .map_err(|e| format!("'{name}' could not be opened at {}: {e}", at.display()))?;
        app.lock()?.reattach(name, at.to_path_buf(), store);
        Ok(())
    };

    let moved = match fm_core::relocate::move_tree(&from, &to, fm_core::relocate::Mode::Auto) {
        Ok(m) => m,
        Err(e) => {
            reopen(&from)?;
            return Err(format!("{e} — nothing was moved; the vault is where it was"));
        }
    };

    if let Err(e) = vaults::set_path(name, &to, &list) {
        // The list still names the old folder, so the files go back there.
        let undone = if moved.copied {
            std::fs::remove_dir_all(&to).is_ok()
        } else {
            std::fs::rename(&to, &from).is_ok()
        };
        if undone {
            reopen(&from)?;
            return Err(format!(
                "the vault list could not be saved ({e}), so the move was undone — the vault is \
                 where it was"
            ));
        }
        reopen(&to)?;
        return Err(format!(
            "the files are now at {}, but the vault list could not be saved ({e}): it will not be \
             found after a restart. Move the folder back to {} to put it where the list expects it",
            to.display(),
            from.display()
        ));
    }
    reopen(&to)?;

    // Last: the old folder of a verified copy. A failure here loses nothing — every file is in
    // the new place — so it is said, not raised.
    let (old_removed, note) = if moved.copied {
        match fm_core::relocate::remove_source(&from) {
            Ok(()) => (true, None),
            Err(e) => (
                false,
                Some(format!(
                    "the old folder could not be removed ({e}); everything is in the new place, so \
                     it can be deleted"
                )),
            ),
        }
    } else {
        (true, None)
    };
    let g = app.lock()?;
    Ok(serde_json::json!({
        "vault": name,
        "from": from.to_string_lossy(),
        "to": to.to_string_lossy(),
        "copied": moved.copied,
        "files": moved.files,
        "bytes": moved.bytes,
        "oldRemoved": old_removed,
        "note": note,
        "vaults": scoped_infos(&g, scope),
    }))
}

/// Clone a collaborator's vault and register it — the other way a vault comes into being.
///
/// Same shape as [`create_vault`] with two additions, and the ordering between them is the
/// whole design:
///
/// **The identity is validated before anything is fetched.** A clone that succeeds and then
/// fails on a mistyped email would leave a real repo on disk that is not a registered vault,
/// in a directory the user cannot retry into because it is no longer empty. Since the
/// validation is pure, it costs nothing to do first — so a bad identity refuses the whole
/// operation while the disk is still untouched.
///
/// **The identity is required, not optional.** A cloned vault has an audience by definition,
/// which is exactly the case where committing as the placeholder attributes everyone's work
/// to one fake person (`decisions.md`: a vault gains an identity when it gains an audience).
/// `create_vault` can reasonably leave it to the placeholder; this cannot.
fn clone_vault(
    app: &App,
    scope: &Scope,
    name: &str,
    path: &str,
    url: &str,
    git_name: &str,
    git_email: &str,
) -> Result<Vec<VaultInfo>, String> {
    let mut g = app.lock()?;

    let check = check_path(&g, scope, app.config.as_deref(), app.config_writable, name, path);
    if !check.ok {
        return Err(refusal(&check, name));
    }
    if url.trim().is_empty() {
        return Err("a shared vault needs the URL of the repo to clone".into());
    }
    // Pre-flight, mirroring `git::set_identity`'s own rules, so the failure lands here rather
    // than after a clone has already written to disk.
    if git_name.trim().is_empty() || git_email.trim().is_empty() {
        return Err("a shared vault needs your name and email — they sign every commit you \
                    make in it, and your collaborators see them"
            .into());
    }
    if !git_email.contains('@') {
        return Err(format!("'{git_email}' is not an email address"));
    }
    let config = app.config.clone().ok_or(
        "there is nowhere to save the vault list on this machine — set FM_VAULTS".to_string(),
    )?;
    let path = PathBuf::from(vaults::expand_home(path));

    fm_core::vcs::clone(url, &path).map_err(|e| format!("could not clone {}: {e}", url.trim()))?;

    // Every way of acquiring a vault goes through the same step, and it runs **before** the
    // identity is set: `naturalise` forgets any committer that arrived with the directory,
    // which is a no-op for a clone (git declines to carry `.git/config`) and essential for
    // any transport that moves the directory whole. Doing it after `set_identity` would
    // erase the identity we just asked the user for.
    fm_core::acquire::naturalise(&path).map_err(|e| {
        format!(
            "cloned into {}, but could not prepare it for this machine: {e} — the clone is \
             on disk and intact; nothing was configured",
            path.display()
        )
    })?;

    fm_core::vcs::set_identity(&path, git_name, git_email).map_err(|e| {
        format!(
            "cloned into {}, but could not set who you are in it: {e} — the clone is on disk \
             and intact; nothing was configured",
            path.display()
        )
    })?;

    let store = fm_core::FileStore::named(&path, name).map_err(|e| {
        format!(
            "cloned into {}, but could not open it as a vault: {e} — the clone is on disk \
             and intact; nothing was configured",
            path.display()
        )
    })?;

    let cfg = VaultConfig { name: name.to_string(), path: path.clone(), restic: None };
    let mut list = g.configs();
    list.push(cfg.clone());
    vaults::save(&list, &config).map_err(|e| {
        format!(
            "the vault was cloned into {}, but the vault list could not be saved: {e} — it is \
             not configured. Nothing was lost; fix that and add it again.",
            path.display()
        )
    })?;

    g.add(cfg, store);
    Ok(scoped_infos(&g, scope))
}

/// Restore a vault from a restic repo and register it — the third way a vault comes into
/// being, and the one for a machine that is not the machine the vault was on.
///
/// Same shape as [`clone_vault`]: validate everything cheap and pure *first*, so a mistyped
/// field refuses while the disk is untouched, and only then touch the network.
///
/// **What you get back is notes and media, with no history.** [`fm_core::backup::backup`]
/// snapshots the vault's own directories and deliberately not its root, so `.git` was never
/// in the repo to come back — which also means no remote, no collaborators, and no identity.
/// That is the honest shape of a backup as an acquisition method and the UI says so in as
/// many words. It is a *recovery*, not a *join*: the vault that arrives is a first-class
/// vault, and if the user later wants collaboration they turn on history and add a remote,
/// exactly as they would for a vault they had made locally.
///
/// **No identity is required, and that is the difference from a clone.** A clone has an
/// audience by definition; a restore has one user by definition — theirs. Demanding a name
/// and email to recover your own notes would be ceremony.
///
/// The password comes from `RESTIC_PASSWORD` and is never taken as an argument, stored, or
/// echoed: the app holds no secret of its own, and a restore is not the place to start.
fn restore_vault(
    app: &App,
    scope: &Scope,
    name: &str,
    path: &str,
    repo: &str,
) -> Result<Vec<VaultInfo>, String> {
    let mut g = app.lock()?;

    let check = check_path(&g, scope, app.config.as_deref(), app.config_writable, name, path);
    if !check.ok {
        return Err(refusal(&check, name));
    }
    if repo.trim().is_empty() {
        return Err("restoring needs the restic repository the backup is in".into());
    }
    // Ask before doing, so "restic isn't installed" is not reported as a failed restore.
    if !backup::available() {
        return Err("restic is not installed on this machine, so there is no backup to \
                    restore from — a vault can still be created here, or cloned with git"
            .into());
    }
    // **Points at the field that exists.** This used to say the app never stores a password and
    // send the reader to an environment variable; since 2026-08-29 it keeps one, `0600`, and the
    // panel asks for it. Advice naming a mechanism the product no longer uses is worse than none.
    let password = crate::secrets::restic_password().ok_or(
        "set the media-backup password in Backup settings — it is what unlocks the repository",
    )?;
    let config = app.config.clone().ok_or(
        "there is nowhere to save the vault list on this machine — set FM_VAULTS".to_string(),
    )?;
    let path = PathBuf::from(vaults::expand_home(path));
    let repo = PathBuf::from(vaults::expand_home(repo));

    std::fs::create_dir_all(&path)
        .map_err(|e| format!("could not create {}: {e}", path.display()))?;

    let restored = fm_core::backup::restore_vault(&repo, &password, &path)
        .map_err(|e| format!("could not restore from {}: {e}", repo.display()))?;

    // The same step every acquisition shares. Here it is mostly the directories — a restic
    // snapshot carries neither `.git` nor an index — but routing through it is what keeps
    // "add a transport" from meaning "reimplement the safety".
    fm_core::acquire::naturalise(&path).map_err(|e| {
        format!(
            "restored into {}, but could not prepare it for this machine: {e} — the files \
             are on disk and intact; nothing was configured",
            path.display()
        )
    })?;

    // A `vault.json` is not in the snapshot (it lives at the vault root, which `backup` does
    // not take), so a vault whose notes were in `docs/` would restore its notes and then be
    // opened looking in `notes/` — every note invisible, and nothing to say why. The
    // snapshot's own recorded paths are the only surviving record of that name, so write the
    // descriptor back from them. Skipped when it is already the default.
    if restored.notes_dir != "notes" {
        let d = fm_core::descriptor::Descriptor {
            notes: Some(PathBuf::from(&restored.notes_dir)),
            ..Default::default()
        };
        d.write_new(&path).map_err(|e| {
            format!(
                "restored into {}, but could not record that its notes are in {}/: {e}",
                path.display(),
                restored.notes_dir
            )
        })?;
    }

    let store = fm_core::FileStore::named(&path, name).map_err(|e| {
        format!(
            "restored into {}, but could not open it as a vault: {e} — the files are on disk \
             and intact; nothing was configured",
            path.display()
        )
    })?;

    // Remember where it came from. A restored vault has no remote and no history, so its
    // restic repo is the only thing connecting it to anywhere — and the user who just typed
    // it should not have to type it again to back up.
    let cfg = VaultConfig {
        name: name.to_string(),
        path: path.clone(),
        restic: Some(repo.to_string_lossy().into_owned()),
    };
    let mut list = g.configs();
    list.push(cfg.clone());
    vaults::save(&list, &config).map_err(|e| {
        format!(
            "the vault was restored into {}, but the vault list could not be saved: {e} — it \
             is not configured. Nothing was lost; fix that and add it again.",
            path.display()
        )
    })?;

    g.add(cfg, store);
    Ok(scoped_infos(&g, scope))
}

/// Where this machine's git credentials live, and whether it has one for a given URL.
#[derive(serde::Serialize)]
struct GitAuth {
    /// `system` — git's credential helper owns it, and we store nothing.
    /// `app`    — no helper exists here, so formicaria keeps the token itself.
    /// `none`   — no git at all; nothing to authenticate with.
    storage: &'static str,
    /// A credential is available for this URL right now. On the desktop this asks the helper,
    /// which is how "it was already set up, like in this repo" answers itself without the user
    /// having to know whether it was.
    have_credential: bool,
    /// Only meaningful for `system`: the helper's name, whether it is plaintext, and a better
    /// one if this machine has it installed.
    helper: Option<fm_core::git::HelperAdvice>,
}

/// The auth situation, as the form needs it.
fn git_auth(url: &str) -> GitAuth {
    if !fm_core::vcs::available() {
        return GitAuth { storage: "none", have_credential: false, helper: None };
    }
    if fm_core::git::available() {
        GitAuth {
            storage: "system",
            have_credential: fm_core::git::credential_exists(url),
            helper: Some(fm_core::git::helper_advice()),
        }
    } else {
        // A phone. There is no helper to ask, so the only question is whether we hold a token —
        // and it is per device, not per URL, because one account per method per device is the
        // stance this design took.
        GitAuth { storage: "app", have_credential: crate::secrets::has_token(), helper: None }
    }
}

/// What the new-vault form shows under a repo URL: can we reach it, and if not, what to do.
#[derive(serde::Serialize)]
struct RemoteProbe {
    /// `reachable` | `needs_auth` | `unreachable` — the shape the UI branches on.
    state: &'static str,
    /// One sentence naming what to do next. Never git's raw text for the two cases we
    /// understand, always git's raw text for the one we do not.
    detail: String,
    /// The credential helper configured on this machine, or `null`. **A program name, never a
    /// secret.** Present so the advice can be specific instead of a link to a manual.
    helper: Option<String>,
    /// `true` when the configured helper keeps credentials in **plaintext**. Worth saying
    /// unprompted: most people running `store` were told to by a tutorial and have no idea
    /// their token is sitting in `~/.git-credentials` in the clear.
    helper_is_plaintext: bool,
}

/// Ask a remote whether we could clone it, and turn the answer into advice.
///
/// **Never fails.** Every outcome — including "there is no git here" — is a state the form
/// renders, because this runs while the user is still typing and an error banner on every
/// keystroke of a half-typed URL would be worse than useless.
fn probe_remote(url: &str) -> RemoteProbe {
    let helper = fm_core::git::credential_helper();
    // `store` is the one that matters: git writes `~/.git-credentials` unencrypted. `cache` is
    // memory-only and fine; the platform keychains are fine.
    let helper_is_plaintext = helper.as_deref().is_some_and(|h| h == "store");
    let advise = |state, detail: String| RemoteProbe {
        state,
        detail,
        helper: helper.clone(),
        helper_is_plaintext,
    };

    if url.trim().is_empty() {
        return advise("unreachable", String::new());
    }
    match fm_core::vcs::probe(url) {
        fm_core::git::Probe::Reachable => {
            advise("reachable", "This repo answered — you can clone it.".into())
        }
        fm_core::git::Probe::NeedsAuth => {
            // The advice is per platform because the *fix* is per platform, and a generic
            // "configure your credentials" is what sends people to a search engine.
            let detail = if fm_core::git::available() {
                match helper.as_deref() {
                    // A helper is configured and we still could not read it: the stored
                    // credential is missing for this host or no longer valid. That is a
                    // different problem from having no helper, and saying so saves an hour.
                    Some(h) => format!(
                        "This repo needs credentials. Git is set up to use the '{h}' helper on                          this machine, but it had nothing valid for this host — the token may                          have expired, or never been saved for it. Authenticate once in a                          terminal (`git ls-remote <url>`) and the helper will remember."
                    ),
                    None => "This repo needs credentials and git has no credential helper                              configured on this machine. Either use an SSH URL (git@…) with a                              key in your agent, or set a helper — `git config --global                              credential.helper` — then authenticate once in a terminal."
                        .into(),
                }
            } else {
                // No git binary: this is the phone. There is no helper to configure and no
                // terminal to authenticate in, so the app has to hold a token itself.
                //
                // **Names where the field actually is.** An earlier draft sent people to
                // Settings, which does not have it — the token input sits directly below this
                // message in the clone form. Advice pointing at the wrong screen is worse than
                // none, because it reads as authoritative.
                "This repo needs credentials. Paste a personal access token below — this \
                 device has no system-wide git configuration to fall back on, so formicaria \
                 keeps it in its own private storage."
                    .into()
            };
            advise("needs_auth", detail)
        }
        // Deliberately git's own words. We did not recognise this, and inventing a friendlier
        // sentence would mean guessing — which is how someone ends up configuring credentials
        // for a URL they simply mistyped.
        fm_core::git::Probe::Unreachable(why) => advise("unreachable", why),
    }
}

/// Where a vault goes, given what the caller asked for.
///
/// **An empty `path` means "you decide", and only a managed installation may decide.** On a
/// phone the form never asks for a folder — there is no path a user could meaningfully type —
/// so it sends the name alone and this resolves it inside `FM_VAULT_ROOT`. On a desktop there
/// is no root, an empty path stays empty, and `check_path` refuses it the way it always has.
///
/// **Resolved here rather than in the UI on purpose.** A browser joining `<root>/<name>` is one
/// `../` away from writing outside the sandbox, and containment that depends on the frontend
/// behaving is not containment. A caller may still name an explicit path — `curl` is a
/// supported client — and on a phone that path is checked by `check_path` like any other.
fn resolve_path(name: &str, path: &str) -> Result<String, String> {
    if !path.trim().is_empty() {
        return Ok(path.to_string());
    }
    match vaults::vault_root() {
        Some(root) => Ok(vaults::contained_path(&root, name)?.to_string_lossy().into_owned()),
        None => Ok(String::new()),
    }
}

/// Why the form said no. One sentence, the most disqualifying first — a list of every
/// complaint at once is how a user fixes one thing and gets a different refusal.
fn refusal(c: &PathCheck, name: &str) -> String {
    if !c.config_writable {
        return "the vault list on disk isn't something we can safely write — fix it first, \
                then try again"
            .into();
    }
    if !c.name_ok {
        return "a vault needs a name".into();
    }
    if c.name_taken {
        return format!("there is already a vault called '{name}'");
    }
    if c.path_taken {
        return "that folder is already a vault".into();
    }
    if let Some(other) = &c.overlaps {
        return format!(
            "that folder is inside '{other}' (or contains it) — one folder cannot be in two \
             audiences at once"
        );
    }
    if c.facts.not_a_directory {
        return "that is a file, not a folder".into();
    }
    if !c.facts.writable {
        return format!("we cannot write to {}", c.facts.path);
    }
    "there is nowhere to save the vault list on this machine — set FM_VAULTS".into()
}

/// The vault list as the UI needs it.
///
/// Takes the **store's** names alongside the configured ones, because a vault may name
/// itself: a `vault.json` in a repo you cloned supplies the audience label when the local
/// vault list has none to give. Config still wins when it has an opinion — that name is the
/// one *this* user chose, and a repo must not rename their audience out from under them —
/// so this only fills a blank. Without it, adopting a repo shows a vault called "".
/// The vault list **as this caller is entitled to see it** — the only way any arm should return it.
///
/// *Vaults are audiences*, and a vault's name discloses: `list_vaults` has been filtered since
/// `Scope` landed for exactly that reason. Five arms return this same shape and **four of them
/// reached `configs()` unfiltered**, so a paired device granted one audience learned the names of
/// all of them (2026-09-08) — and from `backup_status`, their remote URLs and the committer's name
/// and email besides. Each was written correctly in isolation; nothing checked the sum, which is
/// what a duplicated two-line filter buys you. One function now, so the next arm that returns a
/// vault list cannot quietly not have it.
/// The notes' embedded files that are **sound**, read off each file's first bytes; a note left with
/// none is dropped. A file that cannot be found here (not on this device) is left out.
fn sound_only(
    g: &Vaults,
    scope: &Scope,
    notes: Vec<crate::music::AudioNote>,
) -> Vec<crate::music::AudioNote> {
    notes
        .into_iter()
        .filter_map(|mut n| {
            n.tracks.retain(|t| {
                g.find_blob(scope, &t.reference, false)
                    .map(|p| fm_core::blob::media_kind(&p) == fm_core::blob::MediaKind::Sound)
                    .unwrap_or(false)
            });
            (!n.tracks.is_empty()).then_some(n)
        })
        .collect()
}

fn scoped_infos(g: &Vaults, scope: &Scope) -> Vec<VaultInfo> {
    let mine: Vec<VaultConfig> =
        g.configs().into_iter().filter(|c| scope.allows(&c.name)).collect();
    let clocks = g.all.clocks();
    let mut out = infos(&mine);
    for (info, cfg) in out.iter_mut().zip(&mine) {
        info.clock = clocks.iter().find(|(n, _)| *n == cfg.name).and_then(|(_, c)| c.clone());
    }
    out
}

fn infos(v: &[VaultConfig]) -> Vec<VaultInfo> {
    // Derived first for the whole list, because the collision rule needs to see all of them: two
    // vaults cloned from one repo would otherwise show the same label, and an ambiguous vault filter
    // hides notes from the wrong vault. When a label is not unique, **both** fall back to their local
    // names — a duplicate label is worse than a local one.
    let derived: Vec<Option<String>> = v.iter().map(|e| remote_label(&e.path)).collect();
    // Read once per vault and reuse. Best-effort: a vault whose descriptor will not parse still
    // belongs in the list and reports the defaults — `Descriptor::read` is where a malformed file is
    // loudly an error; the vault *list* must not fail to render because one vault has a typo.
    let desc: Vec<Option<fm_core::descriptor::Descriptor>> =
        v.iter().map(|e| fm_core::descriptor::Descriptor::read(&e.path).ok()).collect();
    let labels: Vec<Option<String>> = derived
        .iter()
        .map(|d| {
            let l = d.as_ref()?;
            (derived.iter().filter(|o| o.as_deref() == Some(l.as_str())).count() == 1)
                .then(|| l.clone())
        })
        .collect();
    v.iter()
        .enumerate()
        .map(|(i, e)| VaultInfo {
            // Filled from the open stores by `scoped_infos`, which has them.
            clock: None,
            label: labels.get(i).cloned().flatten(),
            // **Not `store_names[i]`.** That indexed the open stores positionally against the
            // *config* list, and `MultiStore::open_with` skips a vault that fails to open — so the
            // moment any vault was unopenable the two lists had different lengths and this named
            // the wrong vault. Asked of the one function that decides it instead, from data this
            // loop already has.
            name: fm_core::descriptor::vault_name(
                &e.path,
                desc.get(i).and_then(|d| d.as_ref()),
                &e.name,
            ),
            path: e.path.to_string_lossy().into_owned(),
            restic_repo: e.restic.clone(),
            default: i == 0,
            // Best-effort: a vault whose descriptor will not parse still belongs in the list and
            // reports "off", the same as having no opinion. `Descriptor::read` is where a
            // malformed file is loudly an error; the vault *list* must not fail to render because
            // one vault has a typo in a setting.
            git_assets_max: desc.get(i).and_then(|d| d.as_ref().and_then(|d| d.git_assets_max)),
            git_sound: desc.get(i).and_then(|d| d.as_ref().map(|d| d.git_sound)).unwrap_or(false),
            git_video: desc.get(i).and_then(|d| d.as_ref().map(|d| d.git_video)).unwrap_or(false),
            supervision: {
                let sup =
                    desc.get(i).and_then(|d| d.as_ref().map(|d| d.supervision)).unwrap_or_default();
                Supervision { collect: sup.collect, publish: sup.publish }
            },
            // Local `git config` read, beside the `remote_label` spawn above — never a network call.
            identity: vcs::identity(&e.path),
        })
        .collect()
}

/// **The first tests this module has ever had** (2026-09-04).
///
/// `dispatch.rs` is the one command surface — every frontend goes through it — and it contained
/// **zero** `#[test]`. The layer below is well covered (`fm-core`'s eight real-`restic` tests)
/// and the layer above is covered by mocks; the seam between them was where nothing looked.
/// These start with the backup arms, which is where `outstanding.md` §2.10 says the blindness
/// costs most: nothing asserted `backup_status`'s shape, and nothing drove the `backup` arm's
/// refusals.
///
/// **Most of these need nothing installed.** The refusals and the reported shape are exactly the
/// paths that run on a machine which has *not* got everything set up — the machine most likely to
/// be told something wrong — so they are the ones that must never be skipped. Three do need
/// restic (the two restore arms and the snapshot's contents), and each says so and returns rather
/// than failing, because what they prove cannot be proved without it.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::vaults::VaultConfig;
    use fm_core::MultiStore;

    /// **`FM_CONFIG_DIR`, `XDG_CONFIG_HOME` and the stored password are process-global.** Cargo
    /// runs these on many threads in one process, so without this they race: one test clears the
    /// password while another is asserting it is set. Same reason and same shape as
    /// `secrets.rs`'s own `ENV` lock and `backup_records_everything.rs`'s.
    /// `unwrap_or_else(|e| e.into_inner())` so one panic does not poison the mutex and turn a
    /// single failure into every failure.
    use crate::vaults::ENV_LOCK as ENV;

    struct NoHost;
    impl Host for NoHost {
        fn open_external(&self, _p: &Path) -> Result<(), String> {
            Err("not in a test".into())
        }
    }

    /// An app with one real vault directory, its config isolated in a tempdir.
    ///
    /// Returns the `TempDir`s so the caller holds them: dropping one deletes the directory the
    /// app is pointing at, which produces failures that look like bugs in the code under test.
    fn app_with_vault(restic: Option<&str>) -> (tempfile::TempDir, tempfile::TempDir, App) {
        let home = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        std::env::set_var("FM_CONFIG_DIR", home.path());
        std::env::set_var("XDG_CONFIG_HOME", home.path());
        let list = vec![VaultConfig {
            name: "notes".into(),
            path: vault.path().to_path_buf(),
            restic: restic.map(str::to_string),
        }];
        let store = MultiStore::open(&[("notes".to_string(), vault.path().to_path_buf())]).unwrap();
        let app = App::new(store, list, Some(home.path().join("vaults.json")), true);
        (home, vault, app)
    }

    fn call(app: &App, cmd: &str, args: serde_json::Value) -> Result<String, String> {
        dispatch(cmd, &args, &[], app, &NoHost).map(|o| String::from_utf8(o.into_bytes()).unwrap())
    }

    /// **A calendar read through the one door writes a meeting once, and moves it on a bump.**
    /// The end-to-end half of `fm_core::calendar`'s tests: the arm must land notes in the named
    /// vault, find them again on the next read, and never write a second copy.
    #[test]
    fn calendar_sync_creates_once_and_moves_on_a_sequence_bump() {
        let _guard = ENV.lock().unwrap_or_else(|e| e.into_inner());
        let (_home, _vault, app) = app_with_vault(None);
        // **The app's clock decides, not the caller** (2026-10-24, *one app clock*): the offset the
        // request sends is ignored, so a caller can no longer write on another clock than the store's.
        app.clock().set(Some(fm_core::zone::Zone::parse("+08:00").unwrap()));
        let ics = |seq: u32, day: &str| {
            format!(
                "BEGIN:VEVENT\nUID:m1\nSEQUENCE:{seq}\nSUMMARY:Supervision\n\
                 DTSTART:{day}T020000Z\nDTEND:{day}T030000Z\nEND:VEVENT\n"
            )
        };
        let sync = |body: String| {
            let args =
                serde_json::json!({ "vault": "notes", "source": "work", "offset": "-05:00" });
            dispatch("calendar_sync", &args, body.as_bytes(), &app, &NoHost)
                .map(|o| String::from_utf8(o.into_bytes()).unwrap())
        };
        let first = sync(ics(0, "29991012")).unwrap();
        assert!(first.contains("\"created\":1"), "{first}");
        let again = sync(ics(0, "29991012")).unwrap();
        assert!(again.contains("\"created\":0") && again.contains("\"unchanged\":1"), "{again}");
        let moved = sync(ics(1, "29991013")).unwrap();
        assert!(moved.contains("\"moved\":1"), "{moved}");

        let agenda = call(&app, "search", serde_json::json!({ "query": "Supervision" })).unwrap();
        assert_eq!(agenda.matches("Supervision").count(), 1, "exactly one note: {agenda}");
        // `Z` 02:00 on a +08:00 app clock is 10:00 — the clock's offset, never the request's.
        assert!(agenda.contains("2999-10-13T10:00"), "{agenda}");
    }

    /// **Mail through the one door**: a conversation becomes one note holding the exchange, and an
    /// invite in it becomes the same meeting note the calendar would have made.
    #[test]
    fn mail_sync_makes_one_conversation_note_and_reads_the_invite() {
        let _guard = ENV.lock().unwrap_or_else(|e| e.into_inner());
        let (_home, _vault, app) = app_with_vault(None);
        // "Ci vediamo alle 10" and an invite, base64url as Gmail sends it.
        let text = "Q2kgdmVkaWFtbyBhbGxlIDEw";
        let ics =
            "BEGIN:VEVENT\nUID:inv1\nSUMMARY:Revisione\nDTSTART:29991020T100000\nEND:VEVENT\n";
        let enc = |s: &str| {
            const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
            let mut out = String::new();
            for c in s.as_bytes().chunks(3) {
                let n = c
                    .iter()
                    .enumerate()
                    .fold(0u32, |a, (i, x)| a | (u32::from(*x) << (16 - 8 * i)));
                for i in 0..=c.len() {
                    out.push(T[((n >> (18 - 6 * i)) & 63) as usize] as char);
                }
            }
            out
        };
        let batch = serde_json::json!([{
            "id": "m1", "threadId": "t1", "internalDate": "1760000000000",
            "payload": { "mimeType": "multipart/mixed",
                "headers": [{ "name": "Subject", "value": "R: Revisione" }, { "name": "From", "value": "Maria <m@x.it>" }],
                "parts": [
                    { "mimeType": "text/plain", "body": { "data": text } },
                    { "mimeType": "text/calendar", "body": { "data": enc(ics) } }
                ] }
        }]);
        let args = serde_json::json!({ "vault": "notes", "offset": "+08:00" });
        let out = dispatch("mail_sync", &args, batch.to_string().as_bytes(), &app, &NoHost)
            .map(|o| String::from_utf8(o.into_bytes()).unwrap())
            .unwrap();
        assert!(out.contains("\"newConversations\":1"), "{out}");
        assert!(out.contains("\"created\":1"), "the invite became a meeting: {out}");
        let found = call(&app, "search", serde_json::json!({ "query": "Revisione" })).unwrap();
        assert!(found.contains("Revisione"), "{found}");
        let note = call(&app, "search", serde_json::json!({ "query": "vediamo" })).unwrap();
        assert!(
            note.contains("Revisione"),
            "the exchange is in the note, so search finds it: {note}"
        );
        // Read twice, nothing doubles.
        let again = dispatch("mail_sync", &args, batch.to_string().as_bytes(), &app, &NoHost)
            .map(|o| String::from_utf8(o.into_bytes()).unwrap())
            .unwrap();
        assert!(again.contains("\"unchanged\":1"), "{again}");
        assert!(again.contains("\"updatedConversations\":0"), "a re-read changes nothing: {again}");
    }

    #[test]
    fn a_zone_that_is_not_one_is_refused_rather_than_guessed() {
        assert!(commands::parse_zone("+08:00").is_ok());
        assert!(commands::parse_zone("-05:30").is_ok());
        assert!(commands::parse_zone("Asia/Tokyo").is_ok(), "a zone name, since 2026-10-23");
        assert!(commands::parse_zone("").is_ok(), "empty is the computer's own zone");
        // Never a bare city: the zone database's own aliases ("Japan", "Egypt", "Iceland") are
        // valid where the system ships its `backward` links and refused where it does not — this
        // test passed on one machine and failed on GitHub's runner (2026-10-23).
        for bad in ["8", "+8:75", "Tokyo time", "Europe/Atlantis", "+15:00"] {
            assert!(commands::parse_zone(bad).is_err(), "{bad} must be refused");
        }
    }

    /// **The password is reported as a bool and never by value**, and the three conditions behind
    /// `restic_ready` are reported separately so a panel can name which one is missing.
    ///
    /// The value assertion is the one that matters and it is deliberately a search of the whole
    /// serialized response, not of one field: a leak would arrive as a *new* field somebody added
    /// without thinking, and a test that only checks the fields it knows about cannot see that.
    #[test]
    fn backup_status_reports_the_password_as_a_bool_and_never_its_value() {
        let _guard = ENV.lock().unwrap_or_else(|e| e.into_inner());
        let secret = "correct horse battery staple";
        let (_home, _vault, app) = app_with_vault(Some("/tmp/no-such-restic-repo"));
        crate::secrets::save_restic_password(secret).unwrap();

        let out = call(&app, "backup_status", serde_json::json!({})).unwrap();
        assert!(!out.contains(secret), "the restic password must never cross the wire: {out}");
        assert!(out.contains("\"restic_password_set\":true"), "{out}");
        // The repo itself is reported by the vault list, not here: it is a local read, and this
        // command is the slow one. What `backup_status` still owns is whether the tier *will run*.
        assert!(out.contains("\"restic_ready\":true"), "all three conditions are met: {out}");
        let listed = call(&app, "list_vaults", serde_json::json!({})).unwrap();
        assert!(listed.contains("\"restic_repo\":\"/tmp/no-such-restic-repo\""), "{listed}");

        crate::secrets::clear_restic_password().unwrap();
        let out = call(&app, "backup_status", serde_json::json!({})).unwrap();
        assert!(out.contains("\"restic_password_set\":false"), "{out}");
        // **All three conditions, so "ready" means "will work".** With the password gone it must
        // be false even though restic may well be installed and the repo is still configured.
        assert!(out.contains("\"restic_ready\":false"), "{out}");
    }

    /// **A vault that has never been committed says so, and one that has says when.**
    ///
    /// The arm exists because nothing in the app could answer "how long has this been quiet"; the
    /// two states it has to distinguish are the two a chip would get wrong. `None` must survive the
    /// wire as `null` rather than as a zero or a missing key — a client that reads a missing field
    /// as `0` renders "never saved" as *fifty-six years since a save*.
    ///
    /// **The literal shape is asserted on purpose**, and it is why this test earns its keep: it is
    /// what caught `last_sent` and `unsent` joining the row (2026-09-08). Those two carry the same
    /// `null`-is-not-zero rule for the same reason — "never sent" rendered as an age would put the
    /// loudest alert in the app in front of a vault created this morning.
    #[test]
    fn last_commits_reports_never_as_null_and_a_real_commit_as_an_instant() {
        let _guard = ENV.lock().unwrap_or_else(|e| e.into_inner());
        let (_home, vault, app) = app_with_vault(None);

        // A vault with no history at all. Not an error, and not a number.
        let out = call(&app, "last_commits", serde_json::json!({})).unwrap();
        assert_eq!(
            out, r#"[{"vault":"notes","last_commit":null,"last_sent":null,"unsent":null}]"#,
            "{out}"
        );

        // Now give it one commit, through the same routed backend the app uses.
        let note = vault.path().join("notes/01.md");
        std::fs::create_dir_all(note.parent().unwrap()).unwrap();
        std::fs::write(&note, "---\nid: x\n---\n\nhi\n").unwrap();
        if !fm_core::vcs::commit_all(vault.path(), "seed", &[note]).unwrap_or(false) {
            eprintln!("skipping: no usable git here");
            return;
        }
        let out = call(&app, "last_commits", serde_json::json!({})).unwrap();
        let rows: serde_json::Value = serde_json::from_str(&out).unwrap();
        let at = rows[0]["last_commit"].as_i64().expect("an instant, not null");
        // Epoch seconds, not milliseconds and not a git date string: a millisecond value here
        // would read as the year 57000 and a date string would not parse at all.
        assert!(at > 1_700_000_000 && at < 4_000_000_000, "epoch seconds, got {at}");
    }

    /// The `backup` arm's two refusals, which had never been driven.
    ///
    /// Both must name the vault and say what is missing: a backup that declines silently, or with
    /// a generic message, is one somebody assumes ran.
    #[test]
    fn backup_refuses_without_a_repo_and_without_a_password() {
        let _guard = ENV.lock().unwrap_or_else(|e| e.into_inner());

        // No repo configured for this vault.
        let (_home, _vault, app) = app_with_vault(None);
        crate::secrets::save_restic_password("irrelevant here").unwrap();
        let e = call(&app, "backup", serde_json::json!({ "vault": "notes" })).unwrap_err();
        assert!(e.contains("no restic repo configured"), "{e}");
        assert!(e.contains("notes"), "the refusal must name the vault: {e}");

        // A repo, but no password to open it with.
        crate::secrets::clear_restic_password().unwrap();
        let (_home2, _vault2, app) = app_with_vault(Some("/tmp/no-such-restic-repo"));
        let e = call(&app, "backup", serde_json::json!({ "vault": "notes" })).unwrap_err();
        assert!(e.contains("no password"), "{e}");
    }

    /// **A snapshot that crosses the wire saying what it held.**
    ///
    /// The arm answered `nothing()` until 2026-09-05 — `outstanding.md` §2.10's last residue —
    /// so a frontend could learn that a backup had happened and nothing about what was in it.
    /// The panel filled the hole with a fixed phrase, *"notes and attachments"*, which is wrong
    /// for the ordinary vault that has no attachments yet.
    ///
    /// What only this layer can prove: the answer reaches a caller as JSON, keyed by vault, with
    /// `contents` **nested** rather than flattened. The nesting is the point — one nullable field
    /// says *"restic did not describe it"* for the whole summary, where six nullable numbers
    /// would put a caller back to guessing which zero was a zero.
    ///
    /// Proven red by restoring `nothing()` in the arm: the response is `null`, and every
    /// assertion below has nothing to read.
    #[test]
    fn the_backup_arm_says_what_the_snapshot_contained() {
        let _guard = ENV.lock().unwrap_or_else(|e| e.into_inner());
        if !backup::available() {
            eprintln!("skipping: restic is not installed, so no snapshot can be taken");
            return;
        }
        let _cache = ResticCache::scoped();
        let repo = tempfile::tempdir().unwrap();

        let (_home, vault, app) = app_with_vault(Some(repo.path().to_str().unwrap()));
        crate::secrets::save_restic_password("correct horse battery staple").unwrap();

        // One note and deliberately **no `blobs/`** — the case the fixed phrase overstated.
        let notes = vault.path().join("notes");
        std::fs::create_dir_all(&notes).unwrap();
        std::fs::write(notes.join("01.md"), "---\ntype: note\n---\nthe durable knowledge\n")
            .unwrap();

        let out = call(&app, "backup", serde_json::json!({ "vault": "notes" }))
            .expect("the snapshot must succeed");
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();

        assert_eq!(v["vault"], "notes", "keyed by vault, as the panel runs it: {out}");
        assert_eq!(v["notes_dir"], "notes", "{out}");
        assert_eq!(v["blobs"], false, "this vault has no attachments: {out}");

        let c = &v["contents"];
        assert!(c.is_object(), "restic described the snapshot, so this is not null: {out}");
        assert_eq!(
            c["id"].as_str().map(str::len),
            Some(8),
            "the short id, so this and `backup_latest` name the same snapshot: {out}"
        );
        assert_eq!(c["files_new"].as_u64(), Some(1), "the one note: {out}");
        assert!(c["bytes_added"].as_u64().unwrap_or(0) > 0, "{out}");

        crate::secrets::clear_restic_password().unwrap();
    }

    /// A vault that is not ours is refused **before** anything is written.
    ///
    /// The scope check is what stops a paired device reconfiguring an audience it was never
    /// given, and `set_restic_repo` writes the vault list — so the order matters, not just the
    /// verdict.
    #[test]
    fn set_restic_repo_refuses_a_vault_that_is_not_there() {
        let _guard = ENV.lock().unwrap_or_else(|e| e.into_inner());
        let (home, _vault, app) = app_with_vault(None);
        let list = home.path().join("vaults.json");

        let e = call(
            &app,
            "set_restic_repo",
            serde_json::json!({ "vault": "not-a-vault", "repo": "/tmp/x" }),
        )
        .unwrap_err();
        assert!(!e.is_empty(), "an unknown vault must be refused");
        assert!(!list.exists(), "the refusal must come before the vault list is written");
    }

    /// Setting a repo and clearing it both round-trip through the file, not just through memory.
    ///
    /// The distinction is the whole point: an in-memory-only write looks identical until the app
    /// restarts, which is the moment somebody discovers their backups were never configured.
    #[test]
    fn set_restic_repo_round_trips_and_an_empty_value_clears_it() {
        let _guard = ENV.lock().unwrap_or_else(|e| e.into_inner());
        let (home, _vault, app) = app_with_vault(None);

        let out = call(
            &app,
            "set_restic_repo",
            serde_json::json!({ "vault": "notes", "repo": "/tmp/lab-backup" }),
        )
        .unwrap();
        let _ = out;
        let on_disk = std::fs::read_to_string(home.path().join("vaults.json")).unwrap();
        assert!(on_disk.contains("/tmp/lab-backup"), "not persisted: {on_disk}");
        // **Read back from the arm that now produces it.** `backup_status` used to carry
        // `restic_repo` too; it is a local read and belongs on the vault list, which is the one
        // place it comes from since 2026-09-08.
        let listed = call(&app, "list_vaults", serde_json::json!({})).unwrap();
        assert!(listed.contains("/tmp/lab-backup"), "the vault list reports it: {listed}");

        call(&app, "set_restic_repo", serde_json::json!({ "vault": "notes", "repo": "" })).unwrap();
        let listed = call(&app, "list_vaults", serde_json::json!({})).unwrap();
        assert!(listed.contains("\"restic_repo\":null"), "empty must clear it: {listed}");
        let on_disk = std::fs::read_to_string(home.path().join("vaults.json")).unwrap();
        assert!(!on_disk.contains("/tmp/lab-backup"), "still on disk: {on_disk}");
    }

    /// **"Never backed up" and "this machine cannot tell you" are different answers**, and
    /// `backup_latest` has to keep them apart — that separation is the reason the command exists
    /// in the shape it does.
    #[test]
    fn backup_latest_says_why_when_it_cannot_answer() {
        let _guard = ENV.lock().unwrap_or_else(|e| e.into_inner());
        crate::secrets::clear_restic_password().unwrap();

        // No repo: unavailable, and it says which of the three reasons.
        let (_home, _vault, app) = app_with_vault(None);
        let out = call(&app, "backup_latest", serde_json::json!({ "vault": "notes" })).unwrap();
        assert!(out.contains("\"vault\":\"notes\""), "{out}");
        assert!(out.contains("\"id\":null"), "{out}");
        if backup::available() {
            assert!(out.contains("no media-backup repository"), "{out}");
        } else {
            // On a machine with no restic that reason is reported first, and correctly so:
            // there is no point naming a missing repo to someone who has no tool to use it.
            assert!(out.contains("restic is not installed"), "{out}");
        }

        // A repo but no password: a different sentence again.
        let (_home2, _vault2, app) = app_with_vault(Some("/tmp/no-such-restic-repo"));
        let out = call(&app, "backup_latest", serde_json::json!({ "vault": "notes" })).unwrap();
        assert!(out.contains("\"unavailable\":"), "{out}");
        if backup::available() {
            assert!(out.contains("no restic password"), "{out}");
        }
    }

    /// An unreachable repository is **reported, not raised**.
    ///
    /// A backup destination on another machine is unreachable as an ordinary matter, and a panel
    /// that throws on it tells the user less than one that names the repo it could not open. This
    /// is the assertion that keeps `backup_latest` returning `Ok` on a restic failure.
    #[test]
    fn backup_latest_reports_an_unreadable_repo_rather_than_failing() {
        let _guard = ENV.lock().unwrap_or_else(|e| e.into_inner());
        if !backup::available() {
            eprintln!("skipping: restic is not installed, so there is no failure path to drive");
            return;
        }
        let (_home, _vault, app) = app_with_vault(Some("/tmp/definitely-not-a-restic-repo"));
        crate::secrets::save_restic_password("wrong password").unwrap();

        let out = call(&app, "backup_latest", serde_json::json!({ "vault": "notes" }))
            .expect("an unreachable repo is a reported state, never an error");
        assert!(out.contains("could not read"), "{out}");
        assert!(out.contains("definitely-not-a-restic-repo"), "must name it: {out}");
        crate::secrets::clear_restic_password().unwrap();
    }

    /// **A panic must not brick the process.**
    ///
    /// Before 2026-09-04 `lock()` propagated the `PoisonError`, so the *next* command — and every
    /// command after it, from every client, for the life of the process — answered with the
    /// `Display` of a poison error. The agent thread and the webview both dispatch, so a panic in
    /// either took out both. `paper.rs` records this happening for real: one multi-byte character
    /// in one PDF, and the app was unusable until restart.
    ///
    /// Deterministic — no timing, no threads of its own, no subprocess.
    #[test]
    fn a_panic_while_holding_the_vault_lock_does_not_brick_every_later_command() {
        let _guard = ENV.lock().unwrap_or_else(|e| e.into_inner());
        let (_home, _vault, app) = app_with_vault(None);

        // Prove the app works, poison it, prove it still works.
        assert!(call(&app, "list_vaults", serde_json::json!({})).is_ok());
        app.poison_for_test();
        let out = call(&app, "list_vaults", serde_json::json!({}))
            .expect("a poisoned lock must be recovered, not propagated");
        assert!(out.contains("notes"), "and it must still answer correctly: {out}");

        // A *write* has to survive it too — recovery that only served reads would move the failure
        // rather than remove it.
        call(&app, "capture", serde_json::json!({ "body": "after the panic", "vault": "notes" }))
            .expect("writing must work after a recovered poisoning");
    }
    /// **Point restic's cache at a directory this test owns, and unset it again on the way out.**
    ///
    /// `RESTIC_CACHE_DIR` is process-global and `backup::backup` has no parameter for it. Every
    /// test in this module already takes `ENV`, so nothing races *while* it is set — but the
    /// variable would outlive the `TempDir` it names, and the next test to run restic
    /// (`backup_latest_reports_an_unreadable_repo_rather_than_failing`) would inherit a cache
    /// directory deleted underneath it: `mkdir …/data/67: no such file or directory`, which reads
    /// like a permissions problem and is not. That is the trap `known-issues.md` records; in
    /// `fm-core` it took out three tests that never touched the variable at all.
    ///
    /// A `Drop` rather than a line at the end of the test, so a panic part-way cannot leave it
    /// set. The struct's `Drop` runs before its field's, so the variable is gone before the
    /// directory is.
    struct ResticCache(#[allow(dead_code)] tempfile::TempDir);

    impl ResticCache {
        fn scoped() -> Self {
            let dir = tempfile::tempdir().unwrap();
            std::env::set_var("RESTIC_CACHE_DIR", dir.path());
            Self(dir)
        }
    }

    impl Drop for ResticCache {
        fn drop(&mut self) {
            std::env::remove_var("RESTIC_CACHE_DIR");
        }
    }

    /// **The third way a vault comes into being, and the one with no dispatch test** — the last
    /// residue of `outstanding.md` §2.10.
    ///
    /// `restore_vault`'s own doc comment promises the shape: *"validate everything cheap and pure
    /// first, so a mistyped field refuses while the disk is untouched"*. Nothing asserted it, so
    /// what is asserted here is not the wording but the **absence of the destination**: a refusal
    /// that has already created what it declined to fill has half-done the thing it said no to,
    /// and the corrected second attempt then meets a directory that is in its way.
    #[test]
    fn restore_vault_refuses_before_it_creates_the_destination() {
        let _guard = ENV.lock().unwrap_or_else(|e| e.into_inner());
        let (_home, _vault, app) = app_with_vault(None);
        let parent = tempfile::tempdir().unwrap();
        let dest = parent.path().join("recovered");

        // A name already in use — the cheapest check, and the first one.
        let e = call(
            &app,
            "restore_vault",
            serde_json::json!({
                "name": "notes",
                "path": dest.to_str().unwrap(),
                "repo": "/tmp/no-such-restic-repo",
            }),
        )
        .unwrap_err();
        assert!(e.contains("already a vault called 'notes'"), "{e}");
        assert!(!dest.exists(), "a refusal must not have created the destination");

        // A good name and nothing to restore from. The refusal has to name the missing field:
        // an empty repo is otherwise indistinguishable from a restore that failed.
        let e = call(
            &app,
            "restore_vault",
            serde_json::json!({
                "name": "recovered", "path": dest.to_str().unwrap(), "repo": "  ",
            }),
        )
        .unwrap_err();
        assert!(e.contains("restic repository"), "{e}");
        assert!(!dest.exists(), "still nothing on disk");
    }

    /// **The round trip through the dispatch arm, and the one thing only this layer does.**
    ///
    /// `fm-core` covers the restore itself, including that a custom notes directory survives —
    /// but its test writes the descriptor back *inside the test*. The dispatch arm is the only
    /// production code that writes it, and until now nothing executed that line. Without it the
    /// restore succeeds perfectly and the vault opens looking in `notes/`: every note on disk,
    /// every view empty, and nothing on screen to say why.
    ///
    /// So the assertions are the three that belong here rather than one level down — the notes
    /// are visible **through the app**, the vault is in `vaults.json`, and the repo it came from
    /// is remembered there. That last one matters more than it reads: a restored vault has no
    /// remote and no history, so the restic repo is the only thing connecting it to anywhere.
    ///
    /// Proven red by deleting the `if restored.notes_dir != "notes"` block — the restore still
    /// reports success, `vaults.json` is still correct, and `recent` comes back empty.
    #[test]
    fn restore_vault_makes_the_notes_visible_and_remembers_the_repo() {
        let _guard = ENV.lock().unwrap_or_else(|e| e.into_inner());
        if !backup::available() {
            eprintln!("skipping: restic is not installed, so there is nothing to restore from");
            return;
        }
        let _cache = ResticCache::scoped();
        let password = "correct horse battery staple";

        // A source vault that keeps its notes in `docs/` — the case this arm exists for.
        let source = tempfile::tempdir().unwrap();
        std::fs::write(source.path().join("vault.json"), r#"{"notes":"docs"}"#).unwrap();
        {
            let mut s = fm_core::FileStore::named(source.path(), "source").unwrap();
            let mut note = fm_model::Object::new(fm_model::Kind::Note, "kept in docs");
            note.title = Some("the recovered note".into());
            s.put(&note).unwrap();
        }
        let repo = tempfile::tempdir().unwrap();
        backup::backup(source.path(), repo.path(), password).unwrap();

        let (home, _vault, app) = app_with_vault(None);
        crate::secrets::save_restic_password(password).unwrap();
        let parent = tempfile::tempdir().unwrap();
        let dest = parent.path().join("recovered");

        let out = call(
            &app,
            "restore_vault",
            serde_json::json!({
                "name": "recovered",
                "path": dest.to_str().unwrap(),
                "repo": repo.path().to_str().unwrap(),
            }),
        )
        .expect("the restore must succeed");
        assert!(out.contains("recovered"), "the new vault is in the answer: {out}");

        // The descriptor written back — this arm's own contribution, and nothing else's.
        let desc = std::fs::read_to_string(dest.join("vault.json")).expect("a descriptor");
        assert!(desc.contains("docs"), "the notes directory must be recorded: {desc}");

        // And the note is visible *through the app*, not merely present on disk.
        let seen = call(&app, "recent", serde_json::json!({})).unwrap();
        assert!(seen.contains("the recovered note"), "the app must see it: {seen}");

        // Registered, and it remembers where it came from.
        let list = std::fs::read_to_string(home.path().join("vaults.json")).unwrap();
        assert!(list.contains("recovered"), "{list}");
        assert!(
            list.contains(repo.path().to_str().unwrap()),
            "the restic repo it was restored from must be remembered: {list}"
        );

        crate::secrets::clear_restic_password().unwrap();
    }
}
