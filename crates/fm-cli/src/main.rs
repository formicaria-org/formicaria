//! `fm` — the CLI that drives formicaria's core without the GUI. Enough to
//! exercise each slice end-to-end: capture notes to disk, rebuild the index from
//! the files, search, and edit properties.
//!
//! **This CLI shares `fm_app::commands` where the logic is the same, and does not route through
//! `fm_app::dispatch` — by decision, not by debt.** `dispatch` is a JSON *wire* surface for
//! frontends that speak a protocol; a CLI has argv and a terminal, so putting one behind the
//! other would buy nothing and cost a serialization round trip. The goal was ever one command
//! *library*, not one command *door* (`docs/context/decisions.md`). What remains true, and is
//! the thing to watch: a change to a command's behaviour has to be made where **both** callers
//! see it, or `fm` and the server drift apart.

use anyhow::{anyhow, bail, Context, Result};
use clap::{Parser, Subcommand};
use fm_core::{merge, FileStore, Manifest, Reindex, Store};
use fm_model::{Id, Kind, Object};
use fm_query::{Filter, Predicate, Query, SortKey};
use std::path::PathBuf;
use std::str::FromStr;
use time::OffsetDateTime;

#[derive(Parser)]
#[command(name = "fm", about = "formicaria — local research notebook")]
struct Cli {
    /// Vault directory (notes + index). Defaults to ./vault or $FM_VAULT.
    #[arg(long, global = true, env = "FM_VAULT", default_value = "vault")]
    vault: PathBuf,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Capture a note; the text becomes the note body.
    Capture { text: Vec<String> },
    /// Ingest a file as an asset: hash it into the blob store (dedup), extract
    /// searchable text (pdftotext for PDFs), and create an asset note for it.
    Add { path: PathBuf },
    /// List all notes, newest first.
    List,
    /// Full-text search across all notes.
    Search { query: Vec<String> },
    /// Set a property on a note and write it back to disk (bumps `updated`).
    Set {
        /// The note id (ULID).
        id: String,
        /// Property: status, title, due, hard, tags, type, or any custom key.
        key: String,
        /// New value; empty clears an optional or custom property.
        value: Vec<String>,
    },
    /// Show one note's properties and body.
    Show { id: String },
    /// Rebuild the index from the files on disk.
    Reindex,
    /// Check vault integrity (report-only, like `git fsck`). `--scrub` re-hashes
    /// every blob to catch bit-rot. Exits non-zero if any error is found.
    Verify {
        #[arg(long)]
        scrub: bool,
    },
    /// Write manifest.json — the sha256 inventory of the blob store.
    Manifest,
    /// Back up the vault to a restic repo (created on first run). Password from
    /// --password or $RESTIC_PASSWORD.
    Backup {
        repo: PathBuf,
        #[arg(long, env = "RESTIC_PASSWORD", hide_env_values = true)]
        password: String,
    },
    /// Restore the latest snapshot into a directory — test your backups.
    Restore {
        repo: PathBuf,
        dest: PathBuf,
        #[arg(long, env = "RESTIC_PASSWORD", hide_env_values = true)]
        password: String,
    },
    /// Verify a restic repo. --read-data re-reads every pack (off-site scrub).
    Check {
        repo: PathBuf,
        #[arg(long)]
        read_data: bool,
        #[arg(long, env = "RESTIC_PASSWORD", hide_env_values = true)]
        password: String,
    },
    /// Git's merge driver for notes — git calls this, you don't. Merges frontmatter
    /// structurally (`updated` = the later, `tags` unite, `id`/`created` never move)
    /// so two people editing different paragraphs of one note don't conflict on the
    /// `updated:` line we rewrite on every save. Installed by `ensure_repo`; exits 1
    /// on a real conflict, as git's driver contract requires.
    #[command(hide = true)]
    MergeMd {
        /// %O — the common ancestor.
        base: PathBuf,
        /// %A — our version, and where git expects the answer written.
        ours: PathBuf,
        /// %B — their version.
        theirs: PathBuf,
        /// %L — conflict marker length.
        #[arg(default_value_t = 7)]
        marker_size: usize,
    },
    /// Git's merge driver for `manifest.json` — git calls this, you don't. The manifest is a
    /// `sha256 -> size` map of content-addressed blobs, so the merge is a union and **cannot**
    /// conflict; merged as plain text it produced `<<<<<<<` markers inside a JSON file no user
    /// wrote or can resolve. Always exits 0.
    #[command(hide = true)]
    MergeManifest {
        /// %O — the common ancestor.
        base: PathBuf,
        /// %A — our version, and where git expects the answer written.
        ours: PathBuf,
        /// %B — their version.
        theirs: PathBuf,
    },
    /// Git's merge driver for `vault.json` — git calls this, you don't. The vault's settings are
    /// merged key by key, and two different values are both kept (one as `conflict-<key>`), so it
    /// **cannot** conflict; merged as plain text it left `<<<<<<<` markers in a file the vault cannot
    /// open without. Always exits 0.
    #[command(hide = true)]
    MergeVault {
        /// %O — the common ancestor.
        base: PathBuf,
        /// %A — our version, and where git expects the answer written.
        ours: PathBuf,
        /// %B — their version.
        theirs: PathBuf,
    },
}

fn main() -> Result<()> {
    let cli = Cli::parse();

    // The merge driver runs inside git's plumbing, on three temp files, with no vault
    // anywhere in sight — and `--vault` defaults to `./vault`, so opening one below
    // would have a `git pull` silently create a vault directory and an index as a side
    // effect. Answer before the store exists.
    if let Cmd::MergeMd { base, ours, theirs, marker_size } = &cli.cmd {
        return match merge::merge_files(base, ours, theirs, *marker_size)? {
            merge::Merged::Clean => Ok(()),
            // Not an error: git's contract is that a non-zero exit means "I left you a
            // conflict in %A", which is a merge outcome, not a failure. Saying so on
            // stderr would print noise on a perfectly normal pull.
            merge::Merged::Conflicted => std::process::exit(1),
        };
    }
    // Same reasoning, and the same "before the store exists" rule: git runs this on three temp
    // files during a pull, and opening a vault here would create one as a side effect.
    //
    // **This branch must never return Err, and that is a correctness requirement, not tidiness.**
    // `main` is `Result`, so a `?` here becomes exit 1 — and git reads any non-zero exit from a
    // merge driver as "I left you a conflict in %A" while %A is in fact untouched and
    // marker-free. `git.rs::install_merge_driver` documents exactly that trap: the user sees a
    // conflict, opens a file that looks perfectly normal, and resolves it by deleting the other
    // side. Here it is worse than for notes, because `commit_all` refuses to commit *anything*
    // in the vault while a path is unmerged — one unparseable manifest would freeze the lot.
    //
    // So every side is read leniently: a file that will not parse (a manifest committed with
    // conflict markers by the old text merge, a future schema, a half-written temp file) is
    // treated as *no information* rather than as a failure, and the union proceeds from
    // whatever did parse. The worst outcome is a manifest missing some entries, which `verify`
    // reports and `fm manifest` rebuilds.
    if let Cmd::MergeManifest { base, ours, theirs } = &cli.cmd {
        let lenient = |p| Manifest::read_file(p).ok().flatten();
        let merged = Manifest::merge(
            lenient(base).as_ref(),
            &lenient(ours).unwrap_or_default(),
            &lenient(theirs).unwrap_or_default(),
        );
        // A failed write leaves %A exactly as git staged it — ours, clean, no markers — which
        // is a safe answer. Still exit 0: a conflict git cannot show is worse than a manifest
        // that missed an entry.
        if let Err(e) = merged.write_file(ours) {
            eprintln!("fm merge-manifest: keeping our manifest ({e})");
        }
        return Ok(());
    }
    // The same rules for `vault.json`, for the same reason: never `Err`, never a non-zero exit. A
    // side that cannot be read is no information (`descriptor::merge_texts`), and a failed write
    // keeps ours, which git staged clean.
    if let Cmd::MergeVault { base, ours, theirs } = &cli.cmd {
        let read = |p: &PathBuf| std::fs::read_to_string(p).unwrap_or_default();
        let merged = fm_core::descriptor::merge_texts(&read(base), &read(ours), &read(theirs));
        if let Err(e) = std::fs::write(ours, merged) {
            eprintln!("fm merge-vault: keeping our vault.json ({e})");
        }
        return Ok(());
    }

    // Opening the vault rebuilds the index from files — this IS "reindex on
    // reload": every invocation reads the current on-disk truth.
    let mut store = FileStore::open(&cli.vault)
        .with_context(|| format!("opening vault at {}", cli.vault.display()))?;
    // The vault's clock when its `vault.json` states none: its first commit's offset, as the app
    // reads it at start (`decisions.md` 2026-10-23), so `fm show` prints times on this machine's.
    if let Some(z) = fm_core::vcs::founding_offset(&cli.vault)
        .ok()
        .flatten()
        .and_then(fm_core::zone::Zone::fixed)
    {
        store.default_clock(z);
    }
    // And this device's app clock (2026-10-24), so `fm show` prints the times the app shows.
    store.set_clock(fm_app::clock::load());

    match cli.cmd {
        Cmd::Capture { text } => {
            let body = text.join(" ");
            if body.trim().is_empty() {
                bail!("nothing to capture");
            }
            let obj = Object::new(Kind::Note, body);
            let id = obj.id;
            store.put(&obj)?;
            println!("captured {id}  ->  {}/notes/{id}.md", cli.vault.display());
        }
        Cmd::Add { path } => {
            // Streamed from the path, so a large file is never held whole — that is why this
            // does not go through `commands::ingest`, which takes bytes.
            let ing = fm_core::ingest_file(&cli.vault, &path)
                .with_context(|| format!("ingesting {}", path.display()))?;
            // But the *note* is built by the shared function, not a second copy of the same
            // five lines. The copies had already diverged: this one never set `obj.vault`, so
            // a file added here was stamped with no audience.
            let vault_name = store.name().to_string();
            let meta = fm_app::commands::asset_note(&mut store, &cli.vault, &vault_name, &ing)?;
            let id = meta.id.clone();
            let thumbed = fm_core::ingest::thumb_path(&cli.vault, &ing.hash).exists();
            let chars = ing.text.as_deref().map(str::len).unwrap_or(0);
            println!(
                "added asset {id}  ({}, sha256:{}…){}",
                ing.mime,
                &ing.hash[..12],
                if ing.deduped { "  [blob deduped]" } else { "" }
            );
            println!(
                "  {chars} searchable char(s){}",
                if thumbed { ", thumbnail generated" } else { "" }
            );
        }
        Cmd::List => {
            let q = Query { sort: vec![SortKey::desc("created")], ..Default::default() };
            let r = store.query(&q)?;
            println!("{} note(s):", r.total);
            for o in &r.rows {
                println!("  {}  {}  {}", o.id, o.created.date(), first_line(&o.body));
            }
        }
        Cmd::Search { query } => {
            let needle = query.join(" ");
            let q = Query {
                filter: Filter::new().and(Predicate::Text(needle.clone())),
                // The best answers first, as the app orders them; newest among equals.
                sort: vec![SortKey::desc("updated")],
                rank_by: Some(needle.clone()),
                ..Default::default()
            };
            let r = store.query(&q)?;
            println!("{} match(es) for \"{needle}\":", r.total);
            for o in &r.rows {
                let title = o.title.as_deref().unwrap_or_else(|| first_line(&o.body));
                println!("  {}  {}  {}", o.id, o.updated.date(), title);
            }
        }
        Cmd::Set { id, key, value } => {
            let id = Id::from_str(&id).map_err(|_| anyhow!("invalid id: {id}"))?;
            let mut obj = store.get(id)?.ok_or_else(|| anyhow!("no note {id}"))?;
            // Shared with the app's `set_property` (board drag write-back), so a
            // dragged card and `fm set` change the file identically.
            fm_core::apply_property(&mut obj, &key, &value.join(" "))?;
            obj.updated = OffsetDateTime::now_utc();
            store.put(&obj)?;
            println!("set {key} on {id}");
        }
        Cmd::Show { id } => {
            let id = Id::from_str(&id).map_err(|_| anyhow!("invalid id: {id}"))?;
            let o = store.get(id)?.ok_or_else(|| anyhow!("no note {id}"))?;
            print_object(&o);
        }
        Cmd::Reindex => {
            let stats = store.reindex(Reindex::Full)?;
            println!("reindexed: {} file(s) scanned, {} indexed", stats.scanned, stats.updated);
        }
        Cmd::Verify { scrub } => {
            let report = fm_core::verify(&cli.vault, scrub)?;
            for issue in &report.issues {
                let tag = match issue.severity {
                    fm_core::Severity::Error => "ERROR",
                    fm_core::Severity::Warning => "warn ",
                };
                println!("  [{tag}] {}: {}", issue.target, issue.message);
            }
            println!(
                "verified {} note(s), {} blob(s){}: {} error(s), {} warning(s)",
                report.notes,
                report.blobs,
                if report.scrubbed { " (scrubbed)" } else { "" },
                report.errors(),
                report.warnings()
            );
            if !report.ok() {
                std::process::exit(1);
            }
        }
        Cmd::Manifest => {
            let manifest = fm_core::Manifest::build(&cli.vault)?;
            manifest.write(&cli.vault)?;
            println!("wrote manifest.json: {} blob(s) inventoried", manifest.blobs.len());
        }
        Cmd::Backup { repo, password } => {
            let done = fm_core::backup::backup(&cli.vault, &repo, &password)?;
            println!("backed up {} -> restic repo {}", cli.vault.display(), repo.display());
            // **What went in**, in the same breath. `backup` used to answer unit, so this line
            // could only ever say that something had happened — and it said "notes and blobs"
            // whether or not the vault had either.
            let covered = [done.notes_dir.as_deref(), done.blobs.then_some("blobs")]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(" + ");
            match done.contents {
                Some(c) => println!(
                    "  snapshot {} — {covered}: {} new, {} changed, {} unchanged; \
                     {} read, {} added",
                    c.id,
                    c.files_new,
                    c.files_changed,
                    c.files_unmodified,
                    fm_core::descriptor::format_size(c.bytes_processed),
                    fm_core::descriptor::format_size(c.bytes_added),
                ),
                // Written, but not described. Saying so beats printing zeros that read as an
                // empty vault, and beats saying nothing as if the question had not been asked.
                None => println!("  snapshot written — {covered}; restic did not say what it held"),
            }
        }
        Cmd::Restore { repo, dest, password } => {
            fm_core::backup::restore(&repo, &password, &dest)?;
            println!("restored latest snapshot -> {}", dest.display());
        }
        Cmd::Check { repo, read_data, password } => {
            fm_core::backup::check(&repo, &password, read_data)?;
            println!("restic repo OK{}", if read_data { " (data re-read)" } else { "" });
        }
        // Answered above, before the vault was opened.
        Cmd::MergeMd { .. } | Cmd::MergeManifest { .. } | Cmd::MergeVault { .. } => {
            unreachable!("handled before the store is opened")
        }
    }
    Ok(())
}

fn print_object(o: &Object) {
    println!("id      {}", o.id);
    println!("type    {}", o.kind.as_str());
    if let Some(t) = &o.title {
        println!("title   {t}");
    }
    if let Some(s) = &o.status {
        println!("status  {s}");
    }
    if let Some(d) = o.due {
        println!("due     {d}{}", if o.hard { "  (hard)" } else { "" });
    }
    if !o.tags.is_empty() {
        println!("tags    {}", o.tags.join(", "));
    }
    for (k, v) in &o.extra {
        println!("{k:<8}{}", v.display());
    }
    println!("created {}", o.created);
    println!("updated {}", o.updated);
    println!("\n{}", o.body);
}

fn first_line(body: &str) -> &str {
    body.lines().next().unwrap_or("").trim()
}
