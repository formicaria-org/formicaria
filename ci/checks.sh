#!/bin/sh
# Architectural guards, enforced in CI. Any hit fails the build. These are not
# style checks — they defend the two invariants the whole design rests on:
# (1) the query engine never touches storage, and (2) renderers are generic.
# Run locally with:  pixi run checks

fail=0

echo "[check] the gate has the tools its tests need (or it silently proves nothing)..."
# ---------------------------------------------------------------------------------------------
# **Well over a hundred tests in this repo skip rather than fail when a tool is missing**, and a
# run that skipped them reports `ok` in exactly the same words as one that ran them. Most turn on
# `git`; the rest on `restic`. `fm-core/tests/backup.rs` opens by quoting the module's own rule —
# *"an untested backup is not a backup"* — and every one of its tests skips without restic.
#
# **No figures here on purpose** (2026-09-05). This comment used to say "97 … 72 … 7", which was
# wrong on the day it was written (143 and 9), does not add up, and had rotted further by the time
# anyone checked. A number in a comment is a claim nothing verifies; see `known-issues.md`'s trap,
# *a count in a comment is a claim, and it rots*. What matters is the shape, and the shape does not
# change: a gate that can silently cover a large fraction of the suite is not a gate.
#
# The skipping itself is deliberate and right: `fetch.rs` states the reason plainly, *"a gate that
# fails on a train is a gate people learn to ignore"*, and a contributor with no restic should still
# get a useful local run. What was missing is anything that notices the difference. So the *skips*
# stay soft and the *gate* gets loud: `pixi run ci` is the single gate, and a single gate that can
# quietly cover a third of the suite is not one.
#
# `restic`, `poppler` and `libvips` come from `pixi.toml`'s default environment, so they are present
# by construction. **`git` does not** — it is the system binary, deliberately, because git is a
# capability and not a dependency (`decisions.md#git`). That is precisely the one that can go
# missing on a fresh machine or in a bare container.
#
# This is the same principle as the comment-anchoring above: a guard that is disarmed by the
# absence of a tool is worse than no guard, because it reads as protection.
for tool in git restic pdftotext vipsthumbnail; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        echo "  FAIL: '$tool' is not on PATH, so part of the suite would skip and still report ok."
        case "$tool" in
            git) echo "        git is not a pixi dependency (it is a capability, not a dependency)" ;;
            *)   echo "        '$tool' comes from pixi.toml's default environment — are you inside 'pixi run'?" ;;
        esac
        fail=1
    fi
done

echo "[check] seam: fm-query must not depend on a database crate..."
if cargo tree -p fm-query 2>/dev/null | grep -Eiq 'rusqlite|libsqlite3|sqlx|diesel'; then
    echo "  FAIL: fm-query pulls in a storage crate — the query engine must stay storage-free."
    fail=1
fi

echo "[check] seam: fm-query source must not reference the filesystem..."
# Match code, not the doc comments that merely mention these names.
#
# The filter drops lines whose CONTENT begins with `//` — i.e. comment-only lines — by
# anchoring past grep's own `path:lineno:` prefix. It used to be a bare `grep -v '//'`, which
# dropped any line containing `//` anywhere, so `use std::fs; // temporary` sailed straight
# through the guard. Verified: with the old filter that line is MISSED, with this one it is
# CAUGHT. A guard that is disarmed by adding a comment is worse than no guard, because it
# reads as protection.
if grep -REn 'std::(fs|path)|std::io::[A-Za-z]*File' crates/fm-query/src \
    | grep -vE '^[^:]+:[0-9]+:[[:space:]]*//'; then
    echo "  FAIL: fm-query references a filesystem API — the seam is broken."
    fail=1
fi

echo "[check] seam: the notes-only base filter has exactly one definition..."
# `decisions.md`, from the assets exclusion that came first: "Filtering in each renderer was
# rejected — it must be repeated per view and silently forgotten by the next one." That
# prediction came true twice: the discussion ruling enumerated three surfaces, and by the time
# anyone built it `.view` presets and `activity` had shipped in between. So the base filter
# lives in `thread::notes_base()` and nowhere else, and this check is what keeps it there.
#
# `activity` is deliberately exempt: it is a `git log` read-model with no `Filter` to hang a
# predicate on, so it uses `thread::is_message` / `thread::is_proposal` instead. That is why the
# exemption is a *file* and not a blanket allowance.
if grep -REn 'Predicate::Kind\(vec!\[Kind::Note\]\)' crates/fm-app/src \
    | grep -v '^crates/fm-app/src/thread.rs:'; then
    echo "  FAIL: build the notes-only filter with thread::notes_base(), not by hand —"
    echo "        a hand-rolled Kind(Note) omits the message and proposal exclusions."
    fail=1
fi

echo "[check] the app reaches git only through fm_core::vcs..."
# vcs.rs picks the backend; git.rs shells out and there is no `git` binary on Android. Naming a
# backend at a call site is what left the phone reporting "git not installed" while carrying a
# working libgit2 — twice: once for history, and again for the whole proposal lifecycle, which a
# unit test could never catch because the callers simply never called.
#
# Shared TYPES (Accepted/Identity/Pulled/Touch/Probe/HelperAdvice) are UpperCamel, so the [a-z_]
# match excludes them — casing does the allowlisting. The named exceptions genuinely ask "is there
# a git BINARY": credential helpers are a CLI concept libgit2 has no equivalent for. Tests are out
# of the search path by design — the differential harness *must* name both backends.
if grep -REn 'fm_core::git::[a-z_]+|use fm_core::git;' crates/*/src mobile/src-tauri/src \
    | grep -v '^crates/fm-core/src/' \
    | grep -vE '^[^:]+:[0-9]+:[[:space:]]*//' \
    | grep -vE 'fm_core::git::(available|credential_approve|credential_exists|credential_helper|helper_advice)\b'; then
    echo "  FAIL: call fm_core::vcs::… — fm_core::git shells out, and a phone has no git binary."
    fail=1
fi

echo "[check] every routed vcs operation exists on both git backends..."
# `vcs.rs` routes each operation to one of two backends. Its own comment says the `#[cfg]` lives
# *inside* each function "so that a build without the feature still compiles every signature
# identically — the two backends cannot drift in shape without the compiler saying so". True, and only
# for a build that HAS the feature: `pixi run ci` does not build `native-git` (it would compile libgit2
# + OpenSSL from source), so a function added to `git.rs` alone sails through this gate and breaks only
# the phone — which is the device nobody can debug. This grep is that missing half.
#
# **Shape only.** Behavioural parity is what `pixi run test-native-git` is for, and on 2026-07-31 it
# earned that distinction: both backends had `commit_all`, with opposite bugs — the subprocess one
# erroring on every merge commit, the libgit2 one silently committing conflict markers as content.
# Do not read a green grep here as "the backends agree".
missing_backend=""
for fn in $(grep -oE '^route!\([a-z_]+' crates/fm-core/src/vcs.rs | sed 's/^route!(//'); do
    grep -qE "^pub fn ${fn}\b|^pub fn ${fn}\(" crates/fm-core/src/git.rs \
        || missing_backend="$missing_backend git.rs:$fn"
    grep -qE "^pub fn ${fn}\b|^pub fn ${fn}\(" crates/fm-core/src/git_native.rs \
        || missing_backend="$missing_backend git_native.rs:$fn"
done
if [ -n "$missing_backend" ]; then
    echo "  FAIL: routed through vcs but missing from a backend:$missing_backend"
    echo "        A routed operation must exist in BOTH git.rs and git_native.rs. Missing it in"
    echo "        git_native.rs compiles fine here (ci does not build native-git) and breaks only the"
    echo "        phone, where there is no git binary and no way to read the error."
    fail=1
fi

echo "[check] every hand-written vcs arm reaches both backends..."
# The guard above walks `route!(…)` entries only — so a **hand-written** arm is invisible to it,
# and two of them exist because the macro's by-value arm cannot express a `&[PathBuf]`. That is
# exactly how `commit_all_as` shipped calling the subprocess unconditionally: routed nowhere,
# grepped by nothing, and reached on the one device with no `git` binary. It failed silently
# (`dispatch.rs` discards the result) and the agent's commits landed under the vault's default
# identity instead of the model's, for six weeks.
#
# Note the earlier `fm_core::git::` guard cannot see this either: it excludes `crates/fm-core/src/`,
# because that is where both backends legitimately live. This check is that hole.
#
# The exception is genuine: `available()` asks "is there a git BINARY", which is the one question
# libgit2 has no answer to — it is how `native()` decides in the first place.
unrouted=""
for fn in $(grep -oE '^[^/]*crate::git::[a-z_]+' crates/fm-core/src/vcs.rs \
    | grep -oE 'crate::git::[a-z_]+' | sed 's/^crate::git:://' | sort -u); do
    [ "$fn" = "available" ] && continue
    grep -q "crate::git_native::${fn}\b" crates/fm-core/src/vcs.rs || unrouted="$unrouted $fn"
done
if [ -n "$unrouted" ]; then
    echo "  FAIL: vcs.rs calls these on the subprocess backend with no libgit2 arm:$unrouted"
    echo "        Every operation vcs.rs exposes must reach BOTH backends, or it is an operation"
    echo "        the phone cannot perform — and the phone is the device nobody can debug."
    fail=1
fi

echo "[check] libgit2-sys stays nameable on every target that builds native-git..."
# `merge.rs`'s native body engine calls `libgit2_sys::git_merge_file`, and Rust can only *name* a
# crate that is a **direct** dependency — reaching it transitively through `git2` does not count.
# So the moment this declaration sits under a `[target.'cfg(...)']` header, every excluded target
# that compiles `native-git` fails with `cannot find module or crate libgit2_sys`.
#
# That is not hypothetical: on 2026-09-02 it was target-gated while the engine was added, which
# broke the iOS build (found by `ios.yml` rung 1, at the cost of a billed macOS job) and would have
# broken **Windows**, where `fm-serve` enables `native-git`. Neither is visible to `pixi run ci`,
# which never builds the feature — so this grep is the only thing standing between that mistake and
# a red release job.
guard_toml=crates/fm-core/Cargo.toml
if awk '
    /^\[/ { section = $0 }
    /^\[dependencies\.libgit2-sys\]/ { found = 1 }
    /^[[:space:]]*libgit2-sys[[:space:]]*=/ { if (section ~ /^\[target/) { bad = 1 } else { found = 1 } }
    END { exit (bad || !found) ? 0 : 1 }
' "$guard_toml"; then
    echo "  FAIL: libgit2-sys must be an unconditional dependency of fm-core, not target-gated."
    echo "        merge.rs names \`libgit2_sys::\` directly, so every target building native-git"
    echo "        needs the direct edge — Windows and iOS included."
    fail=1
fi

echo "[check] renderers must not hardcode status values..."
if [ -d ui/src/renderers ]; then
    if grep -REniw 'todo|doing|done' ui/src/renderers; then
        echo "  FAIL: a renderer hardcodes a status value; group-by must be generic."
        fail=1
    fi
else
    echo "  (skip: ui/src/renderers does not exist yet)"
fi

echo "[check] a \"Loading…\" shows only when the wait is slow..."
# Each step between views drew "Loading…" for the moment a read took, a flash before the page
# (2026-12-01). The `slow-only` class (`app.css`) holds it back half a second; a new one without it
# brings the flash back.
if grep -RnE '>Loading…<' ui/src --include=*.svelte | grep -v 'slow-only'; then
    echo "  FAIL: a \"Loading…\" without class=\"slow-only\" flashes on every quick read."
    fail=1
fi

echo "[check] no unaudited HTML sink in the UI (note bodies are untrusted in a shared vault)..."
# A note body arrives from collaborators through the `.md` merge driver, so any `innerHTML`/
# `{@html}` is a stored-XSS sink. There are exactly three legitimate ones, all in render.ts and all
# guarded (DOMPurify / KaTeX throwOnError / Mermaid securityLevel:'strict'); each is tagged
# `// sink-ok:`. A new, untagged sink fails the build — forcing a conscious review, not a silent
# reopening. Same comment-anchor trick as the fm-query guard above.
# Match only *writes* — `.innerHTML =`/`.outerHTML =` (assignment, not the `==` of a read
# comparison), `insertAdjacentHTML(`, and Svelte `{@html`. Reads (`x = el.innerHTML`, a test
# assertion) are not sinks. Test files are excluded — they do not ship.
if grep -REn '\.(inner|outer)HTML[[:space:]]*=[^=]|insertAdjacentHTML|\{@html' ui/src \
    | grep -vE '\.test\.ts:' \
    | grep -vE 'sink-ok'; then
    echo "  FAIL: unaudited HTML sink. After review, tag the line '// sink-ok: <reason>', or remove it."
    fail=1
fi

echo "[check] the app asks its questions without git vocabulary..."
# The owner's standing constraint on the review surface: "this has to work without the user knowing
# what a commit is." The supervision record is only as good as the reason a person types into it, and
# a field labelled in plumbing vocabulary is one nobody answers.
#
# Scoped to **labels and placeholders** — the microcopy that asks a person for something — because
# that is where the guard can be true. It deliberately does NOT cover button text or status messages:
# `ProposalReview.svelte` already says "Accept & merge" and "Merged into main", those pre-date this
# rule, and cleaning them up is a separate decision. The point is to stop a *fifth* one appearing in
# the place a user is being asked to write.
bad_copy=$(
    { grep -rhoE 'placeholder="[^"]*"' ui/src --include=*.svelte
      grep -rhoE '<label[^>]*>[^<]*' ui/src --include=*.svelte | sed 's/<label[^>]*>//'; } \
    | grep -inE 'commit|branch|merge|trailer|\bHEAD\b|repository' || true
)
if [ -n "$bad_copy" ]; then
    echo "  FAIL: user-facing microcopy uses git vocabulary:"
    printf '        %s\n' "$bad_copy"
    echo "        Ask the question in the user's words; the plumbing stays underneath."
    fail=1
fi

echo "[check] Mermaid must never run with securityLevel 'loose'..."
# 'strict' strips HTML from diagram labels and disables click-bound scripts — the control that
# holds the one untrusted innerHTML sink (the rendered SVG). 'loose' reopens CVE-2025-54881-class
# stored XSS from a collaborator's diagram. Pin it.
if grep -REn "securityLevel:[[:space:]]*['\"]loose['\"]" ui/src; then
    echo "  FAIL: Mermaid securityLevel 'loose' reopens diagram-label XSS; keep it 'strict'."
    fail=1
fi

echo "[check] a crate that vendors code under an undeclared licence must be in the notices..."
# The gap this defends, and why it is here rather than in deny.toml:
#
# `cargo deny` and `cargo tree` both read a crate's declared `license` field. A crate that
# vendors third-party source under a *different* licence declares only its own, and both
# believe it. `libgit2-sys` is exactly that: it declares `MIT OR Apache-2.0` — true of its
# Rust wrapper — while vendoring libgit2, which is GPL-2.0-only with a linking exception.
#
# cargo-deny cannot be taught this. `[[licenses.clarify]]` is silently inert when a crate has
# a valid `license` field (verified against 0.20.2), so `cargo deny` reports `licenses ok` and
# always will. See the long comment in `deny.toml`.
#
# So this is the gate. `ci/third-party.sh` generates the notices that legally must travel with
# a shipped binary; if such a crate enters the graph without its override there, the artifact
# ships a notice claiming it is MIT/Apache. That is the failure this catches.
#
# Keyed on Cargo.lock so it costs a grep, and so it fires on an *optional* dependency too —
# `fm-core/native-git` is off by default, but the day someone builds with it the notice has to
# already be right.
for crate in libgit2-sys openssl-src; do
    if grep -q "^name = \"$crate\"\$" Cargo.lock 2>/dev/null; then
        if ! grep -q "$crate" ci/third-party.sh; then
            echo "  FAIL: $crate is in Cargo.lock but ci/third-party.sh has no licence override"
            echo "        for it, so THIRD-PARTY.md would state its declared licence, which is"
            echo "        not the whole truth. Add the override before shipping a binary."
            fail=1
        fi
    fi
done

echo "[check] every bundled font family is named in the licence notices..."
# The fonts are the one part of THIRD-PARTY.md that CANNOT be generated, and this is what
# keeps that honest.
#
# `ui/scripts/copy-excalidraw-fonts.mjs` copies font families out of the
# `@excalidraw/excalidraw` package into `ui/public/fonts/`, which Vite emits and
# `crates/fm-serve/build.rs` bakes into the binary — so the `.woff2` files ship, and the OFL
# requires its notice to travel with them. But the npm package ships those files with **no
# licence metadata at all**: no `license` field, no LICENSE beside them, and upstream
# Excalidraw carries none in its own `fonts/` directory either. There is nothing on disk to
# read, so `ci/third-party.sh` types the table by hand from each font project upstream.
#
# A typed table goes stale the moment Excalidraw adds or renames a family — which is exactly
# what the copier's own header warns about for the font *files*. So: the licences are typed,
# and the **set of families** is asserted against what the copier would actually copy.
#
# Hermetic-skip when `ui/node_modules` is absent, like every other check here that needs an
# installed tool: a fresh checkout must still be able to run the gate.
fonts_dir=$(ls -d ui/node_modules/.pnpm/@excalidraw+excalidraw@*/node_modules/@excalidraw/excalidraw/dist/prod/fonts 2>/dev/null | head -1)
if [ -n "$fonts_dir" ] && [ -d "$fonts_dir" ]; then
    # SKIP is read from the copier rather than retyped, so the two cannot disagree about
    # which families are deliberately left out.
    skipped=$(sed -n "s/^const SKIP = new Set(\[\(.*\)\]);/\1/p" ui/scripts/copy-excalidraw-fonts.mjs \
              | tr -d "'\"" | tr ',' '\n' | tr -d ' ')
    for fam in $(ls "$fonts_dir"); do
        case " $(echo $skipped) " in *" $fam "*) continue ;; esac
        # The table's first column is the family; "Lilita" ships as "Lilita One", so match the
        # row prefix rather than requiring the directory name to be the display name.
        if ! grep -q "^    echo \"| $fam" ci/third-party.sh; then
            echo "  FAIL: the whiteboard bundles the font family '$fam', and ci/third-party.sh"
            echo "        has no row for it — so the binary would ship font files with no notice."
            echo "        Find that family's upstream licence and add a row. Do not assume OFL:"
            echo "        ComicShanns is MIT while every other family here is OFL-1.1."
            fail=1
        fi
    done
else
    echo "  (skipped: ui/node_modules has no @excalidraw/excalidraw — run 'pnpm -C ui install')"
fi

echo "[check] TLS uses the ring backend, never aws-lc-rs (licence + toolchain)..."
# `rustls` and `rcgen` both DEFAULT to `aws-lc-rs`, whose licence is
# `ISC AND (Apache-2.0 OR ISC) AND OpenSSL` — and `OpenSSL` is not in deny.toml's allow list, so
# `cargo deny` fails. It also wants cmake and a C toolchain pixi does not provide, so the failure
# on a fresh machine is a confusing build error rather than a licence message.
#
# Both are pinned to `ring` in fm-serve/Cargo.toml. This guards the pin, because the way it breaks
# is silent: any future dependency that enables the default features of either crate drags
# aws-lc-rs back into the graph without touching a line we would notice.
if grep -q '^name = "aws-lc-rs"$' Cargo.lock 2>/dev/null; then
    echo "  FAIL: aws-lc-rs is in Cargo.lock. Something enabled the default features of rustls"
    echo "        or rcgen. Pin them to \`default-features = false, features = [\"ring\", ...]\`."
    echo "        See crates/fm-serve/Cargo.toml."
    fail=1
fi

echo "[check] fm-serve still builds with no default features (std-only, no TLS, no agent)..."
# The crate's own doc promises "std-only networking", and `tls` is the one feature that carries a
# dependency. That promise was never actually gated — this is the compile-time proof, and the same
# guarantee the `agent` feature gives for subprocesses. Cheap: a `check`, not a build.
if command -v cargo >/dev/null 2>&1; then
    if ! cargo check -q -p fm-serve --no-default-features 2>/dev/null; then
        echo "  FAIL: \`cargo check -p fm-serve --no-default-features\` does not compile."
        echo "        Something outside the \`tls\`/\`agent\` features now depends on them."
        fail=1
    fi
else
    echo "  (skipped: cargo not on PATH)"
fi

echo "[check] fm-agent-run still builds on its own, with no features..."
# **A workspace build cannot see this.** `fm-serve` is the only workspace consumer and it hard-enables
# `features = ["download"]`, so cargo's feature unification turns the downloader on for every
# `cargo test --workspace` — and an item that should have been gated behind `download` compiles
# anyway. That is exactly what happened: a `#[cfg(feature = "download")]` written for `pub mod fetch`
# landed on the `pub use fm_agent` re-export above it (2026-09-03), leaving `fetch.rs` compiled with
# `ureq`/`sha2` unlinked. `cargo check -p <crate>` does not unify, so it is the only thing that sees
# it — and it found the bug only because an iOS cross-check happened to be run per-package.
if command -v cargo >/dev/null 2>&1; then
    if ! cargo check -q -p fm-agent-run >/dev/null 2>&1; then
        echo "  FAIL: \`cargo check -p fm-agent-run\` does not compile with no features."
        echo "        Something outside the \`download\` feature now names ureq/sha2/flate2/tar/zip,"
        echo "        or a cfg meant for \`pub mod fetch\` has drifted onto its neighbour."
        # **Show the compiler, not just the guess above.** Two sentences of ours are a hypothesis;
        # rustc knows. Re-run unsuppressed rather than sending the reader to reproduce it by hand.
        cargo check -q -p fm-agent-run 2>&1 | sed 's/^/        /' | head -30
        fail=1
    fi
else
    echo "  (skipped: cargo not on PATH)"
fi

echo "[check] every pixi environment agrees on the JS toolchain (arch of native CLIs)..."
# **This cost a billed macOS job on 2026-09-03.** `nodejs`/`pnpm` were `"*"`, so each environment
# solved its own: on osx-arm64 `default` took pnpm 11.13.1 and `cross` took 12.2.1. iOS rung 1 ran
# every pnpm step in `default` and passed; rung 2 ran them in `cross` (where the iOS rust-std
# packages live), whose pnpm re-resolved `@tauri-apps/cli` to the **darwin-x64** build. The Tauri
# CLI then ran under Rosetta 2 and `brew` refused to install `xcodegen` into an ARM prefix. The
# failure named Rosetta and Homebrew; the cause was two environments disagreeing about pnpm.
#
# `rust` is deliberately NOT compared: `cross` carries std packages built against a newer compiler
# and that divergence is intended (see the comment on [feature.cross.dependencies]). What may never
# diverge is the tool that picks a native binary's architecture. Read from the lock, so it is free
# and needs no Mac. `nodejs` is compared on major.minor only — an exact pin has no `osx-64`
# candidate, so patch drift is allowed and nothing depends on it.
#
# **Honest note on how far this was proven.** Unlike every other guard in this file it could not be
# mutation-tested: with `pnpm` pinned in `[dependencies]`, a conflicting pin in a feature does not
# solve at all (the solver refuses before this could fire), and simply un-pinning does not reproduce
# the old state because the lock is sticky. What *was* verified is the comparison itself — pointed
# at `rust`, it correctly reports `cross: 1.98.0 (vs default: 1.97.1)`, the divergence this check
# deliberately ignores. So: the logic is known good, the invariant currently holds, and this stands
# as a backstop for the case the pin is removed and the lock regenerated from scratch.
if command -v pixi >/dev/null 2>&1; then
    js_ref=""; js_bad=""
    for env in default cross android media; do
        got=$(pixi list -e "$env" --platform osx-arm64 2>/dev/null \
            | awk '/^pnpm /{p=$2} /^nodejs /{sub(/\.[^.]*$/,"",$2); n=$2} END{print "pnpm=" p " node=" n}')
        case "$got" in *"pnpm= "*|*"node=") continue ;; esac
        if [ -z "$js_ref" ]; then js_ref="$got"; js_ref_env="$env"
        elif [ "$got" != "$js_ref" ]; then js_bad="$js_bad\n    $env: $got  (vs $js_ref_env: $js_ref)"
        fi
    done
    if [ -n "$js_bad" ]; then
        echo "  FAIL: pixi environments disagree on the JS toolchain for osx-arm64:"
        printf "$js_bad\n"
        echo "        Pin nodejs/pnpm in [dependencies] so every environment resolves the same."
        echo "        A mismatched pnpm installs a native CLI for the wrong architecture, and the"
        echo "        error you get names Rosetta and Homebrew rather than pixi."
        fail=1
    fi
else
    echo "  (skipped: pixi not on PATH)"
fi

echo "[check] the iOS linker-libs injection still finds its anchor and is idempotent..."
# Without `libz.tbd` and `libiconv.tbd` the iOS app does not link at all — rung 2 died on twelve
# undefined zlib/iconv symbols. `ci/ios-inject-linker-libs.sh` patches the generated (gitignored)
# `project.yml`, so nothing in the repo proves it works; this runs it against a fixture built from
# tauri-cli's own template, which needs no Mac. Checks the anchor is found, both libraries land
# exactly once, and a second run is a no-op rather than a duplicate.
if [ -f ci/ios-inject-linker-libs.sh ]; then
    inj_dir=$(mktemp -d)
    cat > "$inj_dir/project.yml" <<'INJYML'
targets:
  formicaria-mobile_iOS:
    settings:
      base:
        ALWAYS_EMBED_SWIFT_STANDARD_LIBRARIES: true
    dependencies:
      - framework: libapp.a
        embed: false
      - sdk: CoreGraphics.framework
      - sdk: Security.framework
      - sdk: UIKit.framework
      - sdk: WebKit.framework
    preBuildScripts:
      - script: echo build rust
INJYML
    inj_ok=1
    FM_SKIP_XCODEGEN=1 sh ci/ios-inject-linker-libs.sh "$inj_dir/project.yml" >/dev/null 2>&1 || inj_ok=0
    FM_SKIP_XCODEGEN=1 sh ci/ios-inject-linker-libs.sh "$inj_dir/project.yml" >/dev/null 2>&1 || inj_ok=0
    if [ "$inj_ok" != 1 ]; then
        echo "  FAIL: ci/ios-inject-linker-libs.sh errored on a fixture built from tauri's template."
        FM_SKIP_XCODEGEN=1 sh ci/ios-inject-linker-libs.sh "$inj_dir/project.yml" 2>&1 | sed 's/^/        /' | head -6
        fail=1
    fi
    for lib in libz.tbd libiconv.tbd; do
        n=$(grep -c "^      - sdk: $lib\$" "$inj_dir/project.yml" 2>/dev/null || echo 0)
        if [ "$n" != 1 ]; then
            echo "  FAIL: after two runs, '$lib' appears $n time(s) in the patched project.yml,"
            echo "        expected exactly 1 (the injection must be idempotent — it runs on every build)."
            fail=1
        fi
    done
    # It must land inside the dependencies list, not after preBuildScripts.
    if ! awk '/^    dependencies:/{d=1} /^    preBuildScripts:/{d=0} d && /libz\.tbd/{f=1} END{exit !f}' \
        "$inj_dir/project.yml"; then
        echo "  FAIL: libz.tbd was added outside the target's 'dependencies:' block, where XcodeGen"
        echo "        will ignore it and the link will still fail."
        fail=1
    fi
    rm -rf "$inj_dir"
else
    echo "  (skipped: ci/ios-inject-linker-libs.sh not present)"
fi

echo "[check] the iOS plist injection lands the usage descriptions, and is idempotent..."
# **A missing `NS*UsageDescription` terminates the app on iOS** — it is not a denied permission —
# and `＋ Media` reaches the microphone, the camera and the photo library with no platform gate. So
# an injection that silently stopped finding its anchor would ship an app that crashes on a normal
# action. Same fixture shape as the linker-libs check above, built from tauri-cli's own template,
# and needing no Mac: `FM_SKIP_XCODEGEN=1` patches without regenerating.
if [ -f ci/ios-inject-plist.sh ]; then
    pl_dir=$(mktemp -d)
    cat > "$pl_dir/project.yml" <<'PLYML'
targets:
  formicaria-mobile_iOS:
    info:
      path: formicaria-mobile_iOS/Info.plist
      properties:
        LSRequiresIPhoneOS: true
        CFBundleShortVersionString: 0.4.0
        CFBundleVersion: "0.4.0"
    entitlements:
      path: formicaria-mobile_iOS/formicaria-mobile_iOS.entitlements
PLYML
    pl_ok=1
    FM_SKIP_XCODEGEN=1 sh ci/ios-inject-plist.sh "$pl_dir/project.yml" >/dev/null 2>&1 || pl_ok=0
    FM_SKIP_XCODEGEN=1 sh ci/ios-inject-plist.sh "$pl_dir/project.yml" >/dev/null 2>&1 || pl_ok=0
    if [ "$pl_ok" != 1 ]; then
        echo "  FAIL: ci/ios-inject-plist.sh errored on a fixture built from tauri's template."
        FM_SKIP_XCODEGEN=1 sh ci/ios-inject-plist.sh "$pl_dir/project.yml" 2>&1 | sed 's/^/        /' | head -6
        fail=1
    fi
    for k in NSMicrophoneUsageDescription NSCameraUsageDescription \
             NSPhotoLibraryUsageDescription NSLocalNetworkUsageDescription; do
        n=$(grep -c "^        $k: " "$pl_dir/project.yml" 2>/dev/null || true)
        if [ "$n" != 1 ]; then
            echo "  FAIL: after two runs, '$k' appears $n time(s) in the patched project.yml,"
            echo "        expected exactly 1 (the injection must be idempotent — it runs every build)."
            fail=1
        fi
    done
    # It must land inside `info: properties:`, not after `entitlements:`, where XcodeGen ignores it
    # and the app crashes on the first ＋ Media tap instead of at build time.
    if ! awk '/^      properties:/{p=1} /^    entitlements:/{p=0} p && /NSMicrophoneUsageDescription/{f=1} END{exit !f}' \
        "$pl_dir/project.yml"; then
        echo "  FAIL: the usage descriptions landed outside the target's 'info: properties:' map."
        fail=1
    fi
    rm -rf "$pl_dir"
else
    echo "  (skipped: ci/ios-inject-plist.sh not present)"
fi

echo "[check] no multi-line shell value is passed through 'awk -v'..."
# ---------------------------------------------------------------------------------------------
# **POSIX forbids a literal newline in an `awk -v` assignment**, and most awks allow it anyway.
# That gap cost a billed macOS job on 2026-09-09: `ci/ios-inject-plist.sh` passed four lines of
# usage descriptions as `awk -v keys="$KEYS"`, which gawk, mawk and busybox awk all accept — so it
# was green here, green in this very file's own self-test, and green on every runner image — until
# `macos-latest` moved to macOS 26, whose awk enforces the rule. `awk: newline in string`, three
# times, and a failed rung 5. Worse, the script reported it as *"no CFBundleVersion line — the
# template changed"*, sending the reader to re-read tauri-cli's template, which was fine.
#
# **This has to be a textual check, and that is the point.** A behavioural one cannot exist here:
# no awk on this machine rejects the construct, so the self-test above passed the broken script and
# would again. The rule is checkable by reading; the behaviour is not, without the runner.
#
# Pass it through the environment instead — `ENVIRON["NAME"]` is not escape-processed and carries
# newlines untouched.
if ls ci/*.sh >/dev/null 2>&1; then
    awkv=$(python3 - <<'PY'
import pathlib, re
# A variable opened with a single quote and not closed on the same line holds a multi-line value.
open_q = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)='")
use = re.compile(r'-v\s+[A-Za-z_][A-Za-z0-9_]*="\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?"')
hits = []
for f in sorted(pathlib.Path('ci').glob('*.sh')):
    lines = f.read_text().splitlines()
    multi = set()
    for i, line in enumerate(lines):
        m = open_q.match(line)
        if m and line[m.end():].count("'") == 0:
            multi.add(m.group(1))
    for i, line in enumerate(lines, 1):
        if 'awk' not in line:
            continue
        for name in use.findall(line):
            if name in multi:
                hits.append(f"{f}:{i}: awk -v carries multi-line ${name}")
for h in hits:
    print(h)
PY
)
    if [ -n "$awkv" ]; then
        echo "  FAIL: a multi-line shell value is passed through 'awk -v':"
        echo "$awkv" | sed 's/^/          /'
        echo "        POSIX does not allow a newline in a -v assignment. gawk/mawk/busybox accept"
        echo "        it; the awk on macos-latest does not, and the job dies with"
        echo "          awk: newline in string ... at source line 1"
        echo "        Pass it through the environment instead:"
        echo "          NAME=\"\$NAME\" awk '{ ... ENVIRON[\"NAME\"] ... }' file"
        fail=1
    fi
fi

echo "[check] the iOS smoke test's simctl parsers still parse (the only part testable off a Mac)..."
# `ci/ios-smoke.sh` runs on macOS and nowhere else, so almost none of it can be checked here — its
# first real execution is inside a billed CI job. Its *parsers* are the exception: they are pure
# text filters, they are where it is most likely to be quietly wrong, and one of them already was.
# `awk -F'[()]' '{print $2}'` returns the UDID for `iPhone 17 (UDID) (Shutdown)` and the string
# `3rd generation` for `iPhone SE (3rd generation) (UDID) (Shutdown)` — a stock device — which would
# have been handed to `simctl bootstatus` 45 minutes into a paid job. Free to check, so it is checked.
if [ -f ci/ios-smoke.sh ]; then
    if ! sh ci/ios-smoke.sh --self-test >/dev/null 2>&1; then
        echo "  FAIL: \`sh ci/ios-smoke.sh --self-test\` does not pass. Run it to see which parser"
        echo "        broke; the fixtures are captured \`xcrun simctl\` output and are the contract."
        sh ci/ios-smoke.sh --self-test 2>&1 | sed 's/^/        /' | head -12
        fail=1
    fi
else
    echo "  (skipped: ci/ios-smoke.sh not present)"
fi

echo "[check] the iOS packaging parsers still parse (device-vs-simulator, and free-team entitlements)..."
# Same bargain as the smoke test above: `ci/ios-package.sh` (rung 5) is macOS-only, so its two pure
# text filters are the only part checkable here — and both are load-bearing in a way that fails
# *silently* if they break.
#   - the Mach-O platform parser decides device-vs-simulator, and the constants are `2` and `7`.
#     A parser that returned nothing for the numeric form would turn "this is a device build" —
#     the entire question rung 5 exists to answer — into an assertion that always passes.
#   - the entitlements scanner is the only thing in this repo that would notice the app acquiring
#     App Groups, keychain sharing, push or iCloud. Any one of those makes the .ipa unsignable by
#     a free Apple ID, i.e. by every user it is built for.
if [ -f ci/ios-package.sh ]; then
    if ! sh ci/ios-package.sh --self-test >/dev/null 2>&1; then
        echo "  FAIL: \`sh ci/ios-package.sh --self-test\` does not pass. Run it to see which parser"
        echo "        broke; the fixtures are captured \`vtool\`/\`otool\` output and plist text."
        sh ci/ios-package.sh --self-test 2>&1 | sed 's/^/        /' | head -16
        fail=1
    fi
else
    echo "  (skipped: ci/ios-package.sh not present)"
fi

echo "[check] every third-party action is pinned to a commit SHA..."
# ---------------------------------------------------------------------------------------------
# **A tag is a pointer its owner can move; a SHA is not.** `softprops/action-gh-release` runs in
# `release.yml` holding `contents: write` — the one elevated scope in this repo — and on a public
# repository the workflows are readable by anyone deciding whether they are worth attacking.
# Pinning is cheap and the failure it prevents is total.
#
# **`actions/*` is exempt on purpose, not by oversight.** Those are GitHub's own, published from
# the same platform that would have to be compromised to move the tag, so pinning them buys much
# less and costs a Dependabot PR every month. If that judgement changes, delete the exemption —
# but change it deliberately.
#
# `.github/dependabot.yml` keeps the pins current: a pin nobody updates ages past security fixes
# and turns its own version comment into a lie.
if ls .github/workflows/*.yml >/dev/null 2>&1; then
    unpinned=$(grep -hoE 'uses: [A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+' .github/workflows/*.yml \
               | grep -v '^uses: actions/' \
               | grep -vE '@[0-9a-f]{40}$' || true)
    if [ -n "$unpinned" ]; then
        echo "  FAIL: a non-GitHub action is referenced by tag rather than by commit SHA:"
        echo "$unpinned" | sed 's/^/          /'
        echo "        Pin it: 'uses: owner/repo@<40-hex-sha> # vX.Y.Z'. Resolve the SHA with"
        echo "          git ls-remote https://github.com/<owner>/<repo> refs/tags/<tag> 'refs/tags/<tag>^{}'"
        echo "        taking the '^{}' line when there is one (an annotated tag)."
        fail=1
    fi
fi

echo "[check] the macOS workflows stay dispatch-only..."
# ---------------------------------------------------------------------------------------------
# **This replaces "no workflow has gained a push or pull_request trigger" (2026-09-10).** That
# guard was scaffolding for one transition and said so in its own comment — *"delete this whole
# check when the triggers are restored… a guard that outlives its reason becomes a puzzle"*. The
# transition happened: the repo is public, standard runners are free, and `ci.yml` now runs on
# every push to `main` and every pull request, which is what makes a Dependabot PR verifiable
# before it is merged rather than after.
#
# What survives is narrower and is not about money. `cross.yml` and `ios.yml` run on **macOS**,
# take tens of minutes, and answer questions that are situational — "does this still build on a
# Mac", "does the iOS artifact still package". Firing them on every push would bury the signal
# from the one gate anybody reads, and neither is a gate: `pixi run ci` is. They stay deliberate.
for wf in .github/workflows/cross.yml .github/workflows/ios.yml .github/workflows/ios-ladder.yml; do
    [ -f "$wf" ] || continue
    if sed -n '/^on:/,/^[a-z]/p' "$wf" | grep -qE '^\s+(push|pull_request):'; then
        echo "  FAIL: $wf fires automatically. It runs on macOS and takes tens of minutes;"
        echo "        it answers a situational question and is not the gate. Keep it"
        echo "        workflow_dispatch-only — see decisions.md, 'the gate checks pull requests'."
        fail=1
    fi
done
# `android.yml` for a different reason: it ends in a job that holds the signing key. It is started by
# a person (a phone test) or called by `release.yml` on a tag, and by nothing else.
if [ -f .github/workflows/android.yml ] \
    && sed -n '/^on:/,/^[a-z]/p' .github/workflows/android.yml | grep -qE '^\s+(push|pull_request|schedule):'; then
    echo "  FAIL: .github/workflows/android.yml fires on its own. Its last job signs with the release"
    echo "        key; keep it to workflow_dispatch and workflow_call."
    fail=1
fi

echo "[check] every setup-pixi block pins pixi-version (an unpinned one misses the cache every run)..."
# **This is the difference between a warm environment and rebuilding it every job.**
# `setup-pixi@v0.8.1` (`src/cache.ts`) keys its cache on
#   sha256( sha256(pixi.lock) + sha256(environments) + **sha256(the pixi binary)** + path + cwd )
# and calls `cache.restoreCache(paths, key, undefined, ...)` — the third argument is `restoreKeys`,
# so there is **no prefix fallback**: exact match, or a full miss and a full reinstall.
#
# With `pixi-version` unset the action fetches **latest**, so every pixi release — roughly
# fortnightly — changes that binary hash and rotates the key for *every workflow in this repo at
# once*. Manually-dispatched workflows suffer worst: the gap between two `ios.yml` dispatches is
# usually longer than the gap between two pixi releases, so they essentially never hit.
#
# Reported by the owner as "I always see pixi cache misses", 2026-09-03. It was not noise.
if ls .github/workflows/*.yml >/dev/null 2>&1; then
    for wf in .github/workflows/*.yml; do
        # `|| true`, never `|| echo 0`: `grep -c` **prints 0 and exits 1** when it matches
        # nothing, so `|| echo 0` yields the two-line string "0\n0" and the comparison below dies
        # with "integer expected" on the first workflow that has no setup-pixi block.
        blocks=$(grep -c 'prefix-dev/setup-pixi@' "$wf" 2>/dev/null || true)
        pins=$(grep -c '^ *pixi-version:' "$wf" 2>/dev/null || true)
        if [ "$blocks" -gt 0 ] && [ "$pins" -lt "$blocks" ]; then
            echo "  FAIL: $wf has $blocks setup-pixi block(s) but only $pins pixi-version pin(s)."
            echo "        An unpinned block re-downloads the latest pixi, whose binary hash is part"
            echo "        of the cache key — so that job reinstalls its whole environment on every"
            echo "        run, and there are no restoreKeys to soften it. Add 'pixi-version: vX.Y.Z'"
            echo "        as a 'with:' key. Bump every block together when you raise it."
            fail=1
        fi
    done
    # One version across the repo: a job that pins a different pixi builds a different environment.
    vers=$(grep -h '^ *pixi-version:' .github/workflows/*.yml 2>/dev/null | awk '{print $2}' | sort -u)
    if [ "$(printf '%s\n' "$vers" | grep -c .)" -gt 1 ]; then
        echo "  FAIL: the workflows pin more than one pixi version:"
        printf '%s\n' "$vers" | sed 's/^/        /'
        fail=1
    fi
fi

echo "[check] a phone build in release.yml can never cost you the desktop release..."
# ---------------------------------------------------------------------------------------------
# **This replaces "release.yml names nothing iOS" (2026-09-09).** That rule kept the phone builds
# out of the release entirely; `decisions.md` (*every platform is published by the tag*) reverses
# it, because a release that requires a person to remember two hand-attached files is a release
# whose phone half is silently missing whenever they forget.
#
# What the old rule was really protecting survives here as a property rather than a prohibition:
# **a phone build must not be able to fail the release.** Both legs stand on ground this project
# does not control — Apple's SDK, reachable only inside whatever Xcode `macos-latest` is today, and
# ~1 GB of Google's toolchain. `macos-latest` moved to macOS 26 on 2026-09-09 and broke the iOS
# build that same afternoon with no notice. Blocking, that is a broken release; non-blocking, it is
# a missing asset, which is exactly where this project stood before either leg existed.
#
# So: every job in `release.yml` that is not `binaries` or `attach` must be `continue-on-error`.
# Stated that way round on purpose — it holds for a phone leg nobody has added yet.
if [ -f .github/workflows/release.yml ]; then
    non_blocking=$(python3 - <<'PY'
import re, sys
try:
    import yaml
except ImportError:
    sys.exit(0)  # nothing to say without a parser; the yaml check below is the backstop
d = yaml.safe_load(open('.github/workflows/release.yml'))
# **A job that calls another workflow cannot carry `continue-on-error`** — GitHub does not allow the
# key there — so for a call the property is read where it lives: every job of the called file must
# be `continue-on-error`. That is what lets the Android legs sit in `android.yml`, shared with a
# phone test, without the release losing the guarantee.
def soft_job(j):
    if j.get('continue-on-error') is True:
        return True
    uses = str(j.get('uses', ''))
    if uses.startswith('./'):
        called = (yaml.safe_load(open(uses[2:])) or {}).get('jobs') or {}
        return bool(called) and all(c.get('continue-on-error') is True for c in called.values())
    return False
# **A job that waits for `attach` runs after the release is published, so it cannot block it** — and
# it must be allowed to go red, because being seen is its whole use (`update-works`, 2026-10-11:
# "can the previous version update to this one?" is only answerable once this one is out).
def after_publishing(j):
    needs = j.get('needs') or []
    return 'attach' in ([needs] if isinstance(needs, str) else needs)
bad = [n for n, j in (d.get('jobs') or {}).items()
       if n not in ('binaries', 'attach') and not soft_job(j) and not after_publishing(j)]
# A job that needs a `continue-on-error` leg must also survive that leg being *cancelled* (no runner),
# which `continue-on-error` does not cover: without `!cancelled()` in its `if:`, GitHub skips it.
# That skipped `manifest` and `attach` for v0.5.8 and published nothing (2026-10-08).
jobs = d.get('jobs') or {}
soft = {n for n, j in jobs.items() if soft_job(j)}
for n, j in jobs.items():
    needs = j.get('needs') or []
    needs = [needs] if isinstance(needs, str) else needs
    # Only the jobs that gather every leg (they also need `binaries`): `android-sign` needing the
    # build it signs is rightly skipped when that build never ran.
    if 'binaries' in needs and soft.intersection(needs) and '!cancelled()' not in str(j.get('if', '')):
        bad.append(f"{n} (needs a continue-on-error job but has no '!cancelled()' in its if:)")
print('\n'.join(bad))
PY
)
    if [ -n "$non_blocking" ]; then
        echo "  FAIL: a release.yml job can block the release that is not allowed to:"
        echo "$non_blocking" | sed 's/^/          /'
        echo "        Every job but 'binaries' and 'attach' must carry 'continue-on-error: true' (or,"
        echo "        for a job that calls another workflow, every job of that workflow must),"
        echo "        so a phone build that fails costs an asset and never the release itself."
        echo "        See decisions.md, 'every platform is published by the tag'."
        fail=1
    fi
    # **The release builds nothing itself** (2026-10-13): each platform is a workflow a person can
    # also run by hand, and the release calls it as it is. A build step copied back into
    # `release.yml` is two builds that drift apart, which is what `ios.yml` rung 5 and the
    # release's own iOS job had become.
    for leg in desktop ios android; do
        if ! grep -q "uses: ./.github/workflows/$leg.yml" .github/workflows/release.yml; then
            echo "  FAIL: release.yml no longer calls .github/workflows/$leg.yml. Every platform is"
            echo "        built by its own workflow, and the release reuses it exactly."
            fail=1
        fi
        if ! sed -n '/^on:/,/^[a-z]/p' ".github/workflows/$leg.yml" 2>/dev/null | grep -q 'workflow_dispatch:'; then
            echo "  FAIL: .github/workflows/$leg.yml can no longer be run by hand."
            fail=1
        fi
    done
    if grep -qE '^\s+runs-on:.*(macos|windows)' .github/workflows/release.yml \
        || grep -qE 'pixi run (build|-e (cross|android))' .github/workflows/release.yml; then
        echo "  FAIL: release.yml compiles something itself. Builds belong in desktop.yml, ios.yml"
        echo "        and android.yml, which it calls."
        fail=1
    fi
    # And `attach` must still be the only thing that publishes, and only on a tag — so that a
    # `workflow_dispatch` rehearsal on a branch builds every leg and publishes nothing. That
    # rehearsal is the only way to test this file before a tag exists.
    if ! grep -q "startsWith(github.ref, 'refs/tags/v')" .github/workflows/release.yml; then
        echo "  FAIL: release.yml's publishing job is no longer gated on a v* tag, so a manual"
        echo "        dispatch on a branch would publish a release. Restore the guard."
        fail=1
    fi
else
    echo "  (skipped: .github/workflows/release.yml not present)"
fi

echo "[check] no workflow expands a secret inside a run: script..."
# ---------------------------------------------------------------------------------------------
# **A `${{ secrets.X }}` inside a `run:` block is substituted into the shell text before the shell
# ever sees it.** The value becomes part of the script — so it can be broken by a quote in the
# secret, and it reaches anywhere the script text goes. Through `env:` it is passed as an
# environment variable instead and the script only ever names it.
#
# Not theoretical, and not a rule this project invented: surveying how other projects sign Android
# APKs (2026-09-09) found Syncthing-Android interpolating its base64 keystore inline, and Molly
# deliberately not — `printenv KEYSTORE | base64 -d`. This repo had no secrets at all until the
# Android signing key, so the rule is cheap to hold from the first one.
#
# The test: a line mentioning `secrets.` is fine when it is a `KEY: ${{ secrets.X }}` assignment,
# which is what `env:` and `with:` look like. Anything else is an expansion in a script.
if ls .github/workflows/*.yml >/dev/null 2>&1; then
    # **Comments are stripped first**, and the sibling check at "the release stages what the
    # assistant looks for" says why: the first version of that one passed while the staging was
    # deleted, because the *explanation* above it still named the thing. Here it failed the other
    # way round — the comment in `release.yml` explaining this very rule tripped it.
    inline=$(for wf in .github/workflows/*.yml; do
                 grep -nE '\$\{\{[[:space:]]*secrets\.' "$wf" \
                 | grep -vE '^[0-9]+:[[:space:]]*#' \
                 | sed "s|^|$wf:|"
             done \
             | grep -vE ':[[:space:]]*[A-Za-z_][A-Za-z0-9_-]*:[[:space:]]*\$\{\{[[:space:]]*secrets\.[A-Za-z0-9_]+[[:space:]]*\}\}[[:space:]]*$' \
             || true)
    if [ -n "$inline" ]; then
        echo "  FAIL: a secret is expanded somewhere other than a 'KEY: \${{ secrets.X }}' assignment:"
        echo "$inline" | sed 's/^/          /'
        echo "        Pass it through 'env:' and read it in the script with printenv, so the value"
        echo "        never becomes part of the shell text."
        fail=1
    fi
    # **An unsigned intermediate must never reach the release page.** `attach` downloads every
    # artifact of the run with `merge-multiple`, which includes the unsigned APK that the build job
    # hands to the signing job. Published, it would install for nobody and update nothing, while
    # looking exactly as official as the real one. The naming convention and the deletion are one
    # mechanism: if either half goes, this fails.
    # The build lives in `android.yml` since 2026-10-11 and the publishing in `release.yml`, so the
    # two halves are read from the two files — and each must be there, because a guard that looks
    # for a name in the file it has just moved out of passes for ever by finding nothing.
    apk_wf=.github/workflows/android.yml
    if [ ! -f "$apk_wf" ] || ! grep -q "uses: ./$apk_wf" .github/workflows/release.yml; then
        echo "  FAIL: release.yml no longer calls $apk_wf, which is where the Android build and"
        echo "        its signing are. The guards below read that file; restore the call or move them."
        fail=1
    else
        if ! grep -q 'unsigned-android-arm64.apk' "$apk_wf"; then
            echo "  FAIL: the unsigned intermediate is no longer named 'unsigned-…' in $apk_wf, so the"
            echo "        deletion in release.yml's 'attach' cannot match it. The name and the rm are"
            echo "        one mechanism."
            fail=1
        fi
        if ! grep -q 'rm -f dist/unsigned-' .github/workflows/release.yml; then
            echo "  FAIL: $apk_wf builds an unsigned intermediate APK but release.yml's 'attach' never"
            echo "        deletes it from dist/ — so 'merge-multiple' would publish it beside the signed"
            echo "        one. Restore the 'drop the intermediates' step."
            fail=1
        fi
        # A job that writes a signing key to the runner must remove it on a path a failure cannot
        # skip. Syncthing's cleanup sits after ./gradlew under 'set -e', so a failed build leaves it.
        if ! grep -A3 'shred the signing key' "$apk_wf" | grep -q 'if: always()'; then
            echo "  FAIL: $apk_wf writes a signing key to the runner but its cleanup step is not"
            echo "        'if: always()', so a failed build would leave the key on the machine."
            fail=1
        fi
        # **Built with no secret, signed with nothing but the signer.** The split is the point
        # (decisions.md, 2026-09-09): hundreds of build scripts must never share a machine with
        # the key. Moving the jobs must not have merged them.
        if ! python3 - "$apk_wf" <<'PY'
import sys, yaml
jobs = (yaml.safe_load(open(sys.argv[1])) or {}).get("jobs") or {}
build, sign = jobs.get("android-build"), jobs.get("android-sign")
bad = []
if not build or not sign:
    bad.append("it must have an 'android-build' and an 'android-sign' job")
else:
    if "secrets." in yaml.safe_dump(build):
        bad.append("'android-build' names a secret — the job that compiles must hold none")
    if "android-build" not in str(sign.get("needs", "")):
        bad.append("'android-sign' does not wait for 'android-build'")
    if "rust-cache" in yaml.safe_dump(sign):
        bad.append("'android-sign' restores a compiler cache — the job holding the key compiles nothing")
if bad:
    print("  FAIL: " + sys.argv[1] + ": " + "\n        ".join(bad))
    sys.exit(1)
PY
        then
            fail=1
        fi
    fi
fi

echo "[check] a page loads the note editor only when it shows one..."
# Every feature tab is its own page, and what its code imports up front each tab pays for. The note
# editor (~380 KB with CodeMirror) loads when shown (2026-11-17); Home and the Journal each hold a
# journal entry, which is that editor, so importing them up front put it back into every tab: a
# Tasks or Music page included. `browser-check` then read 18-23 MB per extra feature tab against its
# 20 MB budget (2026-11-24). The frame's two files must import those only with `import(...)`.
if grep -nE "^\s*import [^(]*from '\./(HomeView|JournalView|JournalEntry)\.svelte'|^\s*import [^(]*from '\.\./lib/(editor/LiveEditor|NotePanel)\.svelte'" \
    ui/src/feature/Feature.svelte ui/src/feature/Shell.svelte; then
    echo "  FAIL: the frame imports a screen holding the note editor up front (above). Load it when"
    echo "        shown: {#await import('./HomeView.svelte') then { default: HomeView }}."
    fail=1
fi

echo "[check] hiding the bottom bar for the keyboard hands its navigation-bar strip to the body..."
# `--kb` is the keyboard **beyond** the navigation bar, so `--app-h` stops that strip's height below
# the top of the keyboard, and the bottom bar's padding is what fills it. Hide the bar while typing
# and nothing fills it: the last `--safe-bottom` of the note goes under the keyboard. That is how
# the quick row, 44px tall, sat entirely under a 47px strip on a user's phone (2026-10-11) after
# passing a browser check that had simulated a keyboard and no navigation bar.
# **The selector names both editors.** It used to say `textarea.editor:focus`; the editor that
# renders as you write is not a textarea, so that rule would have stopped applying to it and this
# check would have passed with nothing to check (`decisions.md`, 2026-10-11). `:focus-within` is
# true of a focused textarea and of anything focused inside the other editor.
if grep -q 'has(textarea.editor:focus)' ui/src/App.svelte; then
    echo "  FAIL: ui/src/App.svelte keys a keyboard rule on 'textarea.editor:focus', which the editor"
    echo "        that renders as you write never matches. Use '.editor:focus-within'."
    fail=1
fi
# **Since 2026-11-24 the bar steps aside for any field typed into** (`data-typing`, `lib/barAside.ts`),
# not only a note's editor, so the selector is that one, and it must be there: a rename that left
# the bar always shown would otherwise pass with nothing to check.
kb_sel='html\[data-typing\]'
if ! grep -q "$kb_sel) .topbar" ui/src/App.svelte; then
    echo "  FAIL: ui/src/App.svelte no longer has the rule that moves the bottom bar aside while typing"
    echo "        (':global(html[data-typing]) .topbar'). With the keyboard up it sits between the"
    echo "        text and the keys."
    fail=1
fi
# The phone's bar is `TabBar`, not the frame's header: the 2026-10-11 rule lived only on the header,
# so on the phone it never applied (found by the keyboard-up screenshot, 2026-11-24).
if ! grep -q "$kb_sel) .tab-bar" ui/src/lib/TabBar.svelte \
    || ! grep -A1 "$kb_sel) .app.tab-shell > .body" ui/src/App.svelte | grep -q 'padding-bottom: var(--safe-bottom'; then
    echo "  FAIL: the phone's bar (ui/src/lib/TabBar.svelte) must step aside under 'html[data-typing]',"
    echo "        and App.svelte's '.app.tab-shell > .body' take over its '--safe-bottom' under the same"
    echo "        selector, or the last typed line is under the keyboard."
    fail=1
fi
if grep -q "$kb_sel) .topbar" ui/src/App.svelte; then
    if ! grep -A2 "$kb_sel) .body" ui/src/App.svelte | grep -q 'padding-bottom: var(--safe-bottom)'; then
        echo "  FAIL: ui/src/App.svelte hides the bottom bar while typing, but '.body' does not"
        echo "        take over 'padding-bottom: var(--safe-bottom)' under the same selector. The note's"
        echo "        last strip, and the quick row in it, would be under the keyboard."
        fail=1
    fi
fi

echo "[check] the mobile study agent stays behind the feature AND Android (notes-only pays nothing)..."
# The desktop core proves "rm -rf agents/ is byte-identical" with fm-serve's `agent` feature; the
# mobile shell must give the same guarantee, or a notes-only APK silently links the whole model
# runner. `pixi run ci` has no Android toolchain (ruling 3), so this is a structural grep rather
# than a --no-default-features build: the two agent crates must be `optional` (else they stay in the
# graph with the feature off), and lib.rs must gate `mod agent` behind the feature.
mobile_toml=mobile/src-tauri/Cargo.toml
mobile_lib=mobile/src-tauri/src/lib.rs
for dep in fm-agent fm-agent-run; do
    line=$(grep -E "^${dep}[[:space:]]*=" "$mobile_toml" 2>/dev/null || true)
    if [ -z "$line" ]; then
        echo "  FAIL: $mobile_toml has no '$dep = ...' line to check."
        fail=1
    elif ! printf '%s' "$line" | grep -q 'optional = true'; then
        echo "  FAIL: $dep must be 'optional = true' in $mobile_toml, or a --no-default-features"
        echo "        notes-only APK still links the agent. Put it behind the 'agent' feature."
        fail=1
    fi
done
if ! grep -Eq '^default[[:space:]]*=[[:space:]]*\[[^]]*"agent"' "$mobile_toml" 2>/dev/null; then
    echo "  FAIL: $mobile_toml must keep 'default = [\"agent\"]' so the shipped APK has the agent."
    fail=1
fi
# The gate itself: `mod agent;` must be preceded by the cfg, never bare.
#
# **Widened 2026-09-03, and strengthened rather than relaxed.** The gate used to be the literal
# `cfg(feature = "agent")`; it is now `cfg(agent_shell)`, a cfg `mobile/src-tauri/build.rs` emits
# only when the `agent` feature is on *and* the target is Android — Route C
# (`decisions.md#track-m`, *iOS ships agent-free*) expressed as a compile-time fact rather than a
# `--no-default-features` somebody has to remember. So this now checks **both** halves: the module
# is gated, and the thing gating it still derives from the feature and the platform. Dropping
# either half of the build.rs condition fails here.
mobile_build=mobile/src-tauri/build.rs
# **Assert positively that the declaration is there.** The first version of this made the whole
# condition `found && not gated`, which is false — i.e. green — whenever the *first* grep misses:
# a renamed file, a split module, `pub mod agent;`. A guard that a missing target satisfies is not
# a guard, which is the same defect class as the comment one below.
mod_decl=$(grep -nE '^[[:space:]]*(pub )?mod agent;' "$mobile_lib" 2>/dev/null || true)
if [ -z "$mod_decl" ]; then
    echo "  FAIL: no 'mod agent;' declaration in $mobile_lib. If the module moved, re-anchor this"
    echo "        guard on its new home rather than leaving it pointed at nothing."
    fail=1
elif ! grep -B1 -E '^[[:space:]]*(pub )?mod agent;' "$mobile_lib" | grep -q 'cfg(agent_shell)'; then
    echo "  FAIL: 'mod agent;' in $mobile_lib is not gated by #[cfg(agent_shell)]."
    fail=1
fi
# **Comments are stripped first, and that is not fastidiousness.** The first version of this grep
# read the whole file and passed while the Android half was deleted from the code, because the
# module doc quotes `target_os = "android"` in prose. Since only `//` lines can be stripped with a
# grep, block comments are refused outright in this one file — that is cheaper than a comment
# parser and leaves nothing to assume.
if grep -q '/\*' "$mobile_build" 2>/dev/null; then
    echo "  FAIL: $mobile_build contains a /* */ comment. This guard strips only // lines, so a"
    echo "        block comment could satisfy every check below without any code doing so. Use //."
    fail=1
fi
mobile_build_code=$(grep -v '^[[:space:]]*//' "$mobile_build" 2>/dev/null | tr '\n' ' ' || true)
if ! printf '%s\n' "$mobile_build_code" | grep -q 'rustc-cfg=agent_shell'; then
    echo "  FAIL: $mobile_build no longer emits 'agent_shell', so #[cfg(agent_shell)] in"
    echo "        $mobile_lib is dead and the agent is compiled into nothing."
    fail=1
fi
# **The conjunction, not three loose tokens.** Requiring the three names to each appear *somewhere*
# says nothing about how they combine: flipping `&&` to `||`, or `==` to `!=`, leaves all three in
# place and would emit `agent_shell` for **iOS** — the exact failure this guard exists to prevent,
# passing green. So match the whole expression, on the source joined into one line because it wraps.
if ! printf '%s\n' "$mobile_build_code" \
    | grep -Eq 'CARGO_FEATURE_AGENT.*is_some\(\).*&&.*CARGO_CFG_TARGET_OS.*==[[:space:]]*Ok\("android"\)'; then
    echo "  FAIL: $mobile_build does not set 'agent_shell' from CARGO_FEATURE_AGENT *and*"
    echo "        CARGO_CFG_TARGET_OS == Ok(\"android\"). Both halves are load-bearing: the feature"
    echo "        keeps a notes-only APK agent-free, and Android keeps an iOS build compiling at"
    echo "        all (native_lib_dir has no iOS form). The operator between them matters too."
    fail=1
fi

echo "[check] the Android setup hook: no panic path, and the store reachable before slow work..."
# **This is the only thing in `pixi run ci` that looks at the phone's startup at all**, so it is
# checked structurally rather than not at all: `pixi run ci` has no Android toolchain (ruling 3) and
# the mobile crate cannot even compile here (it is workspace-excluded and its desktop tauri backend
# wants webkit2gtk, which this env does not carry). Everything below is a real defect that shipped.
#
# The shape of the bug it pins (a user's phone, 2026-07-31 — "gray screen on the first open, fine
# on the second"): Tauri builds the webview BEFORE this hook runs, so the page is already invoking
# while the hook works; the event loop that delivers a reply does not start until the hook returns;
# and a `?` inside it panics that thread, leaving a live webview with no backend behind it. That is
# not a crash anyone can report — it is a screen that never paints.
# 1) Neither the setup closure nor `boot` may fail upward or panic: the phone must end up with a
#    backend that can *say* what went wrong, which is what `BOOT` holds.
for region in 'setup' 'boot'; do
    case "$region" in
        setup) body=$(awk '/\.setup\(\|app\| \{/{on=1} on{print} on && /^        \}\)/{exit}' "$mobile_lib" 2>/dev/null || true)
               what='the Android setup hook' ;;
        boot)  body=$(awk '/^fn boot\(/{on=1} on{print} on && /^\}/{exit}' "$mobile_lib" 2>/dev/null || true)
               what='fn boot' ;;
    esac
    if [ -z "$body" ]; then
        echo "  FAIL: cannot find $what in $mobile_lib — this guard can no longer see the startup"
        echo "        path. Re-anchor it rather than deleting it."
        fail=1
        continue
    fi
    # `catch_unwind`'s own name is allowed to mention panics; a `?`/unwrap/expect is not.
    if printf '%s\n' "$body" | grep -vE 'catch_unwind|AssertUnwindSafe|^ *//' \
        | grep -nE '\?;|\.unwrap\(\)|\.expect\(|panic!\(|unreachable!' ; then
        echo "  FAIL: $what (lines above) must not use ?/unwrap/expect/panic — a failure there"
        echo "        panics the shell's thread and leaves a webview with no backend, which the user"
        echo "        sees as a blank screen and cannot report. Record it in BOOT and let every"
        echo "        command answer with the reason instead."
        fail=1
    fi
done
# 2) The store must be published before the optional work, or every millisecond of cert-store
#    reading and model launching is a millisecond the UI has no data and cannot say why.
manage_at=$(grep -n '\.manage(\|Manager::manage(' "$mobile_lib" | head -1 | cut -d: -f1)
if [ -z "$manage_at" ]; then
    echo "  FAIL: $mobile_lib never manages the vault store — no command can ever be answered."
    fail=1
else
    for slow in 'install_ca_bundle(&' 'agent::start(' 'ca_bundle::install'; do
        at=$(grep -nF "$slow" "$mobile_lib" | head -1 | cut -d: -f1 || true)
        if [ -n "$at" ] && [ "$at" -lt "$manage_at" ]; then
            echo "  FAIL: '$slow' runs before the store is managed in $mobile_lib. The webview is"
            echo "        already asking by then, so this is dead time the user spends looking at a"
            echo "        startup screen. Keep it after the manage(), off the critical path."
            fail=1
        fi
    done
fi
# 3) The reason has to be recorded somewhere the commands can read it, and a retry has to be able
#    to genuinely retry — a frozen reason is a "Try again" button that cannot help.
if ! grep -q 'static BOOT' "$mobile_lib"; then
    echo "  FAIL: $mobile_lib has no BOOT state — a failed startup then answers commands with"
    echo "        tauri's 'state not managed for field \`app\`' instead of what actually went wrong."
    fail=1
fi
if grep -q 'static BOOT:.*OnceLock' "$mobile_lib"; then
    echo "  FAIL: BOOT must not be a OnceLock — that freezes the first failure for the life of the"
    echo "        process, so the UI's retry re-asks and gets the same stale sentence forever."
    fail=1
fi

echo "[check] every Android IPC command is (async) — a blocking one freezes the screen..."
# **The single biggest cause of "the phone app is unusable".** Three facts compose:
#   1. Android never gets Tauri's async custom-protocol IPC (`canUseCustomProtocol = osName !==
#      'android'`), so it falls back to `window.ipc.postMessage`.
#   2. That is an `@JavascriptInterface` method and wry runs the handler INLINE — a JS->Java bridge
#      call is synchronous, so the page's JS thread is parked until Rust returns.
#   3. A plain `#[tauri::command]` is `ExecutionContext::Blocking` — the body runs before the call
#      returns.
# Net: the UI could not paint for the duration of *any* command, which is why every other cost on
# this platform presented as a freeze rather than as latency. `(async)` makes the macro spawn and
# return immediately.
#
# Structural grep for the same reason as the guards above: `pixi run ci` has no Android toolchain
# and the mobile crate is workspace-excluded, so nothing here compiles it. One forgotten `(async)`
# on a new command silently reintroduces the freeze for that command only — the hardest kind to
# attribute, which is exactly why it is worth a line in CI.
#
# Anchored to the start of the line so the attribute is matched and prose about it is not: this
# file's own doc comments discuss `#[tauri::command]` by name, and an unanchored grep failed on
# them — a guard that cannot be explained in a comment beside itself is a guard people delete.
#
# **Every `.rs` in the crate, and every spelling of the attribute.** The first version of this
# guard matched only the exact literal `#[tauri::command]` in `lib.rs`, which an adversarial review
# showed has two false negatives that both reintroduce the freeze with CI green: a command carrying
# any other argument (`#[tauri::command(rename_all = "snake_case")]`) is blocking and was not
# matched, and a command added to `agent.rs` — or any future module — was not looked at.
#
# So: scan the whole crate, match any `#[tauri::command` attribute, and require a bare `async`
# among its arguments.
for f in mobile/src-tauri/src/*.rs; do
    [ -f "$f" ] || continue
    bad_cmds=$(grep -nE '^[[:space:]]*#\[tauri::command(\]|\()' "$f" 2>/dev/null \
        | grep -vE '#\[tauri::command\(([^)]*,[[:space:]]*)?async[[:space:]]*[,)]' || true)
    if [ -n "$bad_cmds" ]; then
        echo "$bad_cmds" | sed "s|^|  $f:|"
        echo "  FAIL: the commands above are blocking (#[tauri::command] with no 'async'). On"
        echo "        Android that parks the WebView's JS thread for the whole call and the app"
        echo "        freezes. Use #[tauri::command(async)] — on the sync fn, not by making it"
        echo "        'async fn', so no MutexGuard can ever be held across an .await."
        fail=1
    fi
done
if ! grep -rqE '^[[:space:]]*#\[tauri::command\(([^)]*,[[:space:]]*)?async[[:space:]]*[,)]' \
    mobile/src-tauri/src 2>/dev/null; then
    echo "  FAIL: mobile/src-tauri/src exposes no async #[tauri::command] at all — this guard can"
    echo "        no longer see the IPC surface. Re-anchor it rather than deleting it."
    fail=1
fi

echo "[check] the boot gate has a screen for every state (no blank first paint)..."
# The other half of the same bug: `App.svelte`'s gate rendered NOTHING while `vaults === null`, so
# "the backend has not answered yet" and "the backend is dead" were one screen with no words on it.
# The behavioural tests live in `ui/src/App.boot.test.ts` (driven against a mock that can refuse,
# stall and hang); this grep is what stops the *screen* being deleted and the tests being deleted
# with it, since a gate with a missing branch is a one-line regression.
gate=ui/src/App.svelte
if ! grep -q 'Starting' "$gate"; then
    echo "  FAIL: $gate no longer renders <Starting>. Some gate state now paints an empty document,"
    echo "        which on a phone is an unreportable blank screen — there is no console, no stdout"
    echo "        and no logcat there (known-issues.md). Keep a screen for every state."
    fail=1
fi
if [ ! -f ui/src/App.boot.test.ts ]; then
    echo "  FAIL: ui/src/App.boot.test.ts is gone — the slow/refusing/silent-backend cases are the"
    echo "        only tests that can see the blank-screen class of bug. Do not delete them."
    fail=1
fi

echo "[check] docs/context always-read layer: every doc pointer resolves..."
# The always-loaded layer (overview.md + features.md) is a router: it names on-demand files to
# pre-read per hot area. That forcing function is only real if the targets exist — an on-demand doc
# no one is pointed to is invisible, and a pointer to a moved/renamed file is worse than none. So
# every *.md reference in the always-read layer must resolve (relative to docs/context), and every
# `decisions.md#<subject>` the router cites must be a real subject in the decisions index.
missing=""
for ref in $(grep -hoE '[A-Za-z0-9._/-]+\.md' docs/context/overview.md docs/context/features.md | sort -u); do
    case "$ref" in
        ../*|*/MASTERPLAN.md) continue ;;   # outside the context tree; checked elsewhere
    esac
    [ -f "docs/context/$ref" ] || missing="$missing $ref"
done
if [ -n "$missing" ]; then
    echo "  FAIL: the always-read layer points at file(s) that do not exist:$missing"
    echo "        fix the link, or the router sends the next agent to a dead end."
    fail=1
fi
for subj in $(grep -hoE 'decisions\.md#[a-z-]+' docs/context/overview.md docs/context/features.md | sed -E 's/.*#//' | sort -u); do
    if ! grep -q "#${subj}\`" docs/context/decisions.md; then
        echo "  FAIL: the router cites decisions.md#${subj}, but decisions.md has no #${subj} subject."
        fail=1
    fi
done

echo "[check] no personal identifiers in tracked files (this repo is public)..."
# **Irreversible the moment the repo is public**, which is why it is a guard and not a review note.
# Found on 2026-09-05, all of it in `docs/context/`: a session file linked the maintainer's Claude
# account to the GitHub account that owns the remotes; `device-resources.md` and a session carried
# a user's phone by exact retail model number and its RAM in kB — a per-unit fingerprint, not a
# hardware class; and four files carried `/home/<user>` paths.
#
# The SoC, core count and RAM in GB stayed: they are the measurement every benchmark rests on, and
# they describe millions of devices. What goes is anything identifying a *unit* or a *person*.
# A unit's model number is caught by its shape (two year digits, three more, then letters), so no
# real one is spelled here. The git author name is
# not covered here because every commit already carries it.
#
# `/home/you`, `/home/ada`, `/home/user` and friends are the documentation placeholders this repo
# writes by convention — they are the *right* thing to publish, so they are allowed by name. What
# is caught is a `/home/<anything-else>`, i.e. somebody's actual login leaking through a path.
leaks=$(git grep -nIE '/home/[a-z][a-z0-9_-]*|\b2[0-9]{4}[A-Z]{3,5}[A-Z0-9]?\b|[a-zA-Z0-9._%+-]+@(gmail|outlook|hotmail|yahoo|icloud)\.[a-z]+' \
        -- . ':!ci/checks.sh' ':!ui/pnpm-lock.yaml' ':!Cargo.lock' 2>/dev/null \
        | grep -vE '/home/(you|ada|alice|bob|user|username|me|someone|USER|x)([^a-z0-9_-]|$)')
if [ -n "$leaks" ]; then
    echo "  FAIL: personal identifier(s) in tracked files:"
    echo "$leaks" | head -20 | sed 's/^/        /'
    echo "        Replace with a role — \"a user's Android device\", \"a home directory\"."
    echo "        Every technical point these make survives redaction."
    fail=1
fi

# **And no account of the owner's own circumstances** (2026-10-23): comments, tests and records
# had narrated a person's phone, laptop, vault and mail ("measured on the owner's phone") — where
# they are, what they carry, who writes to them. Describe it as a role instead: "a user's phone".
# Case-insensitive on its own, so the unit-number shape above keeps its exact case.
owner=$(git grep -nIiE "owner'?s (own |real |private |personal )?(phones?|laptops?|devices?|vaults?|mail|mailbox|gmail|inbox|conversations|desktop|notes?)\b" \
        -- . ':!ci/checks.sh' ':!*.lock' ':!ui/pnpm-lock.yaml' 2>/dev/null)
if [ -n "$owner" ]; then
    echo "  FAIL: the owner's own circumstances described in tracked files:"
    echo "$owner" | head -20 | sed 's/^/        /'
    echo "        Write the role instead — \"a user's phone\", \"a user's vault\" — and leave out where"
    echo "        they are, which device, and who is in their mail (CLAUDE.md, *Never write personal details*)."
    fail=1
fi

echo "[check] every 'pixi run <task>' in the docs is a task that exists..."
# The toolchain is pixi-only, so a documented command is the *only* way in — and a reader who types
# one that does not exist has no way to tell a typo from a missing dependency. `MASTERPLAN.md` sent
# people to `pixi run dev` and `pixi run lint`, neither of which has ever existed.
# `pixi run cargo …` and friends are not tasks: pixi also runs a binary from the environment.
# `keytool` is Java's, in the `fdroid` environment (`pixi run -e fdroid keytool`, the repo key).
known_bins="cargo pnpm npm node python3 python sh bash git restic mdbook adb keytool"
# **Two repositories make the app since 2026-10-18**: the assistant's tasks (fetch-model, model-bench,
# check-pins, integration, …) live in Myrme's `pixi.toml`, read here at the tag this build pins
# (through `cargo metadata`, like the cross-crate guards below). A documented task must exist in
# one of the two; history that names one of Myrme's stays true.
task_names() {
    grep -oE '^[a-z][a-z0-9_-]* = |^\[tasks\.[a-z0-9_-]+\]' "$1" | sed 's/ = //; s/\[tasks\.//; s/\]//'
}
myrme_src=$(sh ci/myrme-src.sh 2>/dev/null || true)
myrme_pixi=${myrme_src:+$myrme_src/pixi.toml}
if [ -z "$myrme_pixi" ] || [ ! -f "$myrme_pixi" ]; then
    echo "  FAIL: cannot find Myrme's pixi.toml through \`cargo metadata\`."
    fail=1
fi
pixi_tasks=$( { task_names pixi.toml; [ -f "$myrme_pixi" ] && task_names "$myrme_pixi"; } | sort -u)
badtask=
for t in $(git grep -ohE 'pixi run (-e [a-z]+ )?[a-z][a-z0-9_-]*' -- '*.md' | awk '{print $NF}' | sort -u); do
    echo "$pixi_tasks" | grep -qx "$t" && continue
    echo "$known_bins" | grep -qw "$t" && continue
    badtask="$badtask $t"
done
if [ -n "$badtask" ]; then
    echo "  FAIL: the docs tell a reader to run pixi task(s) that do not exist:$badtask"
    echo "        Add the task to pixi.toml, or fix the doc. A pixi-only project has no fallback."
    fail=1
fi

echo "[check] every test-* task is in the gate, or says why not..."
# `pixi run ci` is the single gate. `test-native-git` — nine suites over the libgit2 backend that
# Android, iOS and Windows actually ship, including the regression test for a bug that **froze
# vaults** — was not in it, and nothing said so. A task can be left out for a good reason (build
# cost); what it may not be is left out silently. Mark it with `# not-in-ci: <reason>` on the line
# above and the omission becomes a decision somebody made.
# Read the whole `[tasks.ci]` section, not a fixed number of lines after the header: the section
# carries a comment explaining why `test-native-git` is in it, and an `-A 2` window missed the
# `depends-on` line entirely — reporting every task as absent, including the ones present.
ci_deps=$(awk '/^\[tasks\.ci\]/{p=1;next} /^\[/{p=0} p' pixi.toml | grep 'depends-on')
notin=
for t in $(grep -oE '^test-[a-z0-9-]+' pixi.toml | sort -u); do
    echo "$ci_deps" | grep -q "\"$t\"" && continue
    grep -B 1 "^$t = " pixi.toml | grep -q '# not-in-ci:' && continue
    notin="$notin $t"
done
if [ -n "$notin" ]; then
    echo "  FAIL: test task(s) neither in [tasks.ci] nor marked '# not-in-ci: <reason>':$notin"
    echo "        A suite the single gate never runs is a suite nobody runs."
    fail=1
fi

echo "[check] every dispatch arm has a mock, so a UI test cannot pass for the wrong reason..."
# `ui/src/lib/mock.ts` answers the Rust backend for `pnpm dev` and for every UI test. An arm with no
# `case` there does not fail loudly — the mock's fallthrough answers, so a feature is undevelopable
# and untestable in the UI and nothing says which. The chunked-ingest arms (`ingest_chunk`,
# `ingest_finish`, `ingest_cancel`, 2026-09-04) shipped this way: the path built to lift the phone's
# size limit had no mock at all.
arms=$(awk 'NR>=505 && /^        "[a-z_0-9]+"( \| "[a-z_0-9]+")* =>/' crates/fm-app/src/dispatch.rs \
       | sed 's/=>.*//' | grep -oE '"[a-z_0-9]+"' | tr -d '"' | LC_ALL=C sort -u)
nomock=
for a in $arms; do
    grep -qE "case '$a'|case \"$a\"" ui/src/lib/mock.ts || nomock="$nomock $a"
done
if [ -n "$nomock" ]; then
    echo "  FAIL: dispatch arm(s) with no case in ui/src/lib/mock.ts:$nomock"
    echo "        Add one. Without it the arm is unreachable under 'pnpm dev' and invisible to"
    echo "        every UI test, which is how a shipped feature stays undeveloped in the UI."
    fail=1
fi

echo "[check] every manual image is referenced, and every reference exists..."
# A committed screenshot nobody prints is a file that rots unseen — `settings.png` was regenerated
# by `pixi run shots` on every run and referenced by no page. The reverse is worse: a reference to a
# missing image renders as a broken box in a manual someone is reading to learn the app.
for f in docs/src/images/*.png; do
    b=$(basename "$f")
    grep -rqF "images/$b" docs/src/ || { echo "  FAIL: docs/src/images/$b is referenced by no page."; fail=1; }
done
for ref in $(grep -rhoE '\(\.\./images/[a-z0-9_-]+\.png\)|\(images/[a-z0-9_-]+\.png\)' docs/src/ | grep -oE '[a-z0-9_-]+\.png' | sort -u); do
    [ -f "docs/src/images/$ref" ] || { echo "  FAIL: the manual references images/$ref, which does not exist."; fail=1; }
done

echo "[check] every decision carries a subject tag (the only way anyone finds it)..."
# `overview.md`'s router and `CLAUDE.md`'s four questions both say the same thing: find a decision by
# grepping its `#subject`. That is the documented retrieval path and the only one — the file is 5,800
# lines, uses two heading conventions that interleave, and is **not** in date order, so position tells
# a reader nothing.
#
# **Fifty of its 156 headings carried no tag** (found 2026-09-05), including foundational ones —
# *files-as-truth*, *`git2` is rejected*, *Backup is two tiers*, *Collaboration is git, exposed*.
# A third of the log was unreachable by the method the project tells everyone to use, and nothing
# said so: grep finds what it finds, and silence reads like absence.
#
# Tags are also the file's only cross-document handle. `README.md`: "cite rulings by subject
# (`decisions.md#tag`), never by number" — a rule that cannot be kept for an entry with no subject.
untagged=$(grep -n '^## ' docs/context/decisions.md \
    | grep -vE '#(seams|git|sync|track-m|ui|vault|data|toolchain|agent)' \
    | grep -v 'Subject index')
if [ -n "$untagged" ]; then
    echo "  FAIL: decision heading(s) with no #subject tag:"
    echo "$untagged" | sed 's/^/        /'
    echo "        Add one of #seams #git #sync #track-m #ui #vault #data #toolchain #agent to the"
    echo "        heading. Without it the entry is reachable only by reading 5,800 lines in order,"
    echo "        which is the one thing this file's own header tells you not to do."
    fail=1
fi

echo "[check] every on-demand context doc is reachable from the router..."
# The forward direction has been checked since the layer was built: a pointer in overview.md or
# features.md must resolve. **The reverse was never checked**, and it is the direction that hides
# things (added 2026-09-05). README.md says the always-read layer is the only entry point and the
# rest is "pulled on demand via the router" — so a doc no row names is, by the layer's own rules,
# invisible. Seven were: 1,680 lines, including plan.md (which calls itself "the single forward
# document") and collaboration-design.md. Two of them carried roughly half the false status claims
# in the whole layer, which is not a coincidence — nobody reads what nobody is sent to, so nobody
# corrects it either.
#
# Exact match, not substring: `grep -qF plan.md` is satisfied by "papers-plan.md", which is how
# this stayed invisible to a first attempt at the same check.
unrouted=""
for f in docs/context/*.md; do
    b=$(basename "$f")
    case "$b" in README.md|overview.md|features.md) continue ;; esac
    esc=$(printf '%s' "$b" | sed 's/[.[\*^$]/\\&/g')
    grep -qE "(^|[^A-Za-z0-9._-])$esc" docs/context/overview.md docs/context/features.md \
        || unrouted="$unrouted $b"
done
if [ -n "$unrouted" ]; then
    echo "  FAIL: on-demand doc(s) no router row names:$unrouted"
    echo "        Add a router row in overview.md (or a features.md pointer), or move the file to"
    echo "        docs/context/archive/ if it is no longer current. A doc nobody is sent to is one"
    echo "        nobody corrects."
    fail=1
fi

echo "[check] the always-read context layer stays under its size budget..."
# The always-read layer (overview.md + features.md) is loaded every session, and the whole reason
# this structure exists is that an ever-growing always-loaded file is what makes an agent skim and
# ignore it. Enforce the ceiling rather than hope for it — re-bloat cannot ship green. If this
# trips, the fix is to MOVE detail into an on-demand file and add a router row, never to raise the
# cap. (~400 lines is the researched budget; the seam mechanics stay in, everything else earns it.)
always_read_budget=420
always_read_lines=$(cat docs/context/overview.md docs/context/features.md | wc -l)
if [ "$always_read_lines" -gt "$always_read_budget" ]; then
    echo "  FAIL: overview.md + features.md = ${always_read_lines} lines, over the ${always_read_budget} budget."
    echo "        Move detail to an on-demand doc + add a router row; do not raise the cap."
    fail=1
fi
# **And in bytes, because the line cap was being bypassed by wrapping less** (added 2026-09-05).
# The layer sat at 269 lines — comfortably inside a 420-line cap — and 34 KB, because features.md
# averages ~470 bytes per line against overview.md's ~77, with one row over 3,000 characters. What
# costs an agent its attention is the bytes; the line count only ever approximated them. Both stay:
# they measure different failure modes (one enormous row, versus a hundred small ones), and a cap
# that can be evaded by pressing a different key is not a cap.
always_read_bytes_budget=36000
always_read_bytes=$(cat docs/context/overview.md docs/context/features.md | wc -c)
if [ "$always_read_bytes" -gt "$always_read_bytes_budget" ]; then
    echo "  FAIL: overview.md + features.md = ${always_read_bytes} bytes, over the ${always_read_bytes_budget} budget."
    echo "        This is the cap the line count could not enforce. Move detail to an on-demand doc"
    echo "        and add a router row; do not raise the cap."
    fail=1
fi

echo "[check] no zombie 'fixed' entries in the two queues (delete when fixed)..."
# Both files state this rule for themselves. known-issues.md: "when you fix something, delete its
# entry." outstanding.md, more sharply: "This file is a queue, not a log. When an entry is fixed,
# delete it — the first version kept its fixed entries struck through, and within a day it had
# become a changelog with nothing to do in it." The story of a fix lives in git + sessions/; a
# durable lesson belongs in known-issues' traps or in decisions.md, not in a strikethrough.
#
# **This check caught nothing for its whole life** (repaired 2026-09-05). It was `FIXED` — upper
# case only, while every real entry writes `**Fixed 2026-09-04**` — and `[^*]*`, which cannot cross
# the bold markers those entries all use. Nought for 24. It also read known-issues.md alone, so
# outstanding.md, the file with the stricter rule and 15 of the 24, was never looked at.
# A guard that greps for a shape nothing in the tree has is the thing `ci/checks.sh:22` warns
# about, wearing a different hat: it is not disarmed by a comment, it was never armed.
if grep -niE '~~.*~~.*(fixed|closed|done|resolved)' docs/context/known-issues.md docs/context/outstanding.md; then
    echo "  FAIL: delete the struck-through fixed entr(y/ies) above — keep only the durable lesson,"
    echo "        in known-issues' traps or decisions.md. The fix's story is in git + sessions/."
    echo "        Both files carry this rule in their own opening lines."
    fail=1
fi

echo "[check] the launcher puts the previous version back — missing, or unable to start..."
# **The five lines the whole in-place update rests on** (`decisions.md`, 2026-09-10). The updater
# renames `program/` aside to `.fm-backup-<version>` and renames the new one in; between those two
# renames — and after any update that stopped partway — `program/fm-serve` does not exist. What
# turns that from "terminal required" into "double-click the thing you already double-click" is a
# preamble in the launcher.
#
# **Rehearsed, not asserted.** The Windows `.bat` and `.vbs` have been executed by nobody
# (`known-issues.md`), so the one platform that CAN be exercised here is exercised properly: a real
# folder, a real interrupted swap, and the real script with only its final `exec` replaced. A guard
# that greps for the word "backup" would pass on a preamble that does nothing.
launcher="packaging/launcher/Start formicaria.sh"
if [ ! -f "$launcher" ]; then
    echo "  FAIL: $launcher is missing. If the launcher moved, re-anchor this test on its new home"
    echo "        rather than leaving it pointed at nothing."
    fail=1
else
    rescue_tmp=$(mktemp -d)
    # The launcher, with its `exec` replaced so the test ends instead of starting a server.
    sed 's|^exec "$here/program/fm-serve"$|echo LAUNCHED|' "$launcher" > "$rescue_tmp/start.sh"
    chmod +x "$rescue_tmp/start.sh"

    setup_app() {
        rm -rf "$rescue_tmp/app"
        mkdir -p "$rescue_tmp/app/program" "$rescue_tmp/app/.fm-backup-v0.5.0"
        printf '#!/bin/sh\necho old\n' > "$rescue_tmp/app/.fm-backup-v0.5.0/fm-serve"
        chmod +x "$rescue_tmp/app/.fm-backup-v0.5.0/fm-serve"
        cp "$rescue_tmp/start.sh" "$rescue_tmp/app/start.sh"
    }

    # 1. The failure this exists for: an interrupted swap left no program binary at all.
    setup_app
    out=$("$rescue_tmp/app/start.sh" 2>&1) || true
    if [ ! -x "$rescue_tmp/app/program/fm-serve" ]; then
        echo "  FAIL: the launcher did not put the previous version back."
        echo "        Output: $out"
        fail=1
    elif [ -d "$rescue_tmp/app/.fm-backup-v0.5.0" ]; then
        echo "  FAIL: the backup was copied rather than moved — a second failure would find two."
        fail=1
    elif ! printf '%s' "$out" | grep -q LAUNCHED; then
        echo "  FAIL: the launcher recovered but then did not start the app."
        echo "        Output: $out"
        fail=1
    fi

    # 2. **An ordinary start must not touch anything.** A rescue that fires when the app is fine
    #    would silently downgrade every user on every launch — worse than the bug it prevents.
    setup_app
    printf '#!/bin/sh\necho new\n' > "$rescue_tmp/app/program/fm-serve"
    chmod +x "$rescue_tmp/app/program/fm-serve"
    "$rescue_tmp/app/start.sh" >/dev/null 2>&1 || true
    if [ ! -d "$rescue_tmp/app/.fm-backup-v0.5.0" ]; then
        echo "  FAIL: a normal start consumed the backup. The way back must survive being unused."
        fail=1
    elif [ "$(cat "$rescue_tmp/app/program/fm-serve")" != "$(printf '#!/bin/sh\necho new\n')" ]; then
        echo "  FAIL: a normal start replaced a working program with the previous version."
        fail=1
    fi

    # 3. **A version that starts and then dies is the failure the missing-file check cannot see.**
    #    The launcher counts starts and formicaria clears the count once it is serving, so three
    #    starts that never get that far roll back. Without this, "it installed and now nothing
    #    works" has no way out that does not involve a terminal.
    setup_app
    printf '#!/bin/sh\necho NEW-BROKEN\n' > "$rescue_tmp/app/program/fm-serve"
    chmod +x "$rescue_tmp/app/program/fm-serve"
    sed -i.bak 's|^echo LAUNCHED$|"$here/program/fm-serve"|' "$rescue_tmp/app/start.sh" 2>/dev/null         || sed -i 's|^echo LAUNCHED$|"$here/program/fm-serve"|' "$rescue_tmp/app/start.sh"
    for _ in 1 2 3; do (cd "$rescue_tmp/app" && ./start.sh >/dev/null 2>&1) || true; done
    last=$( (cd "$rescue_tmp/app" && ./start.sh 2>&1) || true )
    if ! printf '%s' "$last" | grep -q "old"; then
        echo "  FAIL: three starts that never became healthy did not roll back to the previous"
        echo "        version. A new build that will not run would leave the user stuck."
        echo "        Output: $last"
        fail=1
    fi

    # 4. **And a healthy version must never be rolled back.** formicaria clears the counter once it
    #    is up, so the count only ever accumulates across starts that failed. If a cleared counter
    #    still rolled back, every user would be downgraded on their fourth launch.
    setup_app
    printf '#!/bin/sh\necho new\n' > "$rescue_tmp/app/program/fm-serve"
    chmod +x "$rescue_tmp/app/program/fm-serve"
    for _ in 1 2 3 4 5; do
        (cd "$rescue_tmp/app" && ./start.sh >/dev/null 2>&1) || true
        rm -f "$rescue_tmp/app/.fm-attempts"   # what a healthy formicaria does for itself
    done
    if [ ! -d "$rescue_tmp/app/.fm-backup-v0.5.0" ]; then
        echo "  FAIL: a version that starts cleanly was rolled back anyway."
        fail=1
    fi

    # 5. **Nothing to go back to must say so, not loop.** With no backup, the old code zeroed the
    #    counter anyway, so the count ran 1, 2, 3, "putting the previous version back", 1, 2, 3 —
    #    forever, printing a sentence that was false and changing nothing. Going back is now a
    #    button, so this state is one deliberate press away from a folder that looked healthy.
    setup_app
    rm -rf "$rescue_tmp/app/.fm-backup-v0.5.0"
    printf '#!/bin/sh\necho NEW-BROKEN\n' > "$rescue_tmp/app/program/fm-serve"
    chmod +x "$rescue_tmp/app/program/fm-serve"
    for _ in 1 2 3; do (cd "$rescue_tmp/app" && ./start.sh >/dev/null 2>&1) || true; done
    last=$( (cd "$rescue_tmp/app" && ./start.sh 2>&1) || true )
    if printf '%s' "$last" | grep -q "putting the previous version back"; then
        echo "  FAIL: the launcher claims it restored a previous version when there is none."
        echo "        That message repeating forever is what it looks like to a user with no terminal."
        fail=1
    fi
    if ! printf '%s' "$last" | grep -q "no earlier one here"; then
        echo "  FAIL: with nothing to go back to, the launcher must say so and name the download."
        echo "        Output: $last"
        fail=1
    fi

    # 7. **The developer launcher makes the same promise** (`decisions.md`, 2026-10-11): a copy
    #    built from source installs a release into `target/app/`, and `packaging/formicaria.sh` is
    #    what chooses between that and the build made here. Its three choices, with the real script
    #    in a fake checkout and only its final `exec` replaced.
    dev="packaging/formicaria.sh"
    if ! grep -q 'FM_LAUNCHER=2' "$dev" || ! grep -q 'FM_APP_DIR=' "$dev"; then
        echo "  FAIL: $dev does not set FM_LAUNCHER=2 and FM_APP_DIR, so a copy built from source"
        echo "        cannot install a release from Settings."
        fail=1
    else
        co="$rescue_tmp/checkout"
        setup_checkout() {
            rm -rf "$co"
            mkdir -p "$co/packaging" "$co/target/release" "$co/ui/dist" "$co/.pixi/envs/default/bin"
            sed 's|^    exec "$RUN"$|    echo "LAUNCHED ${RUN#$REPO/}"; exit 0|' "$dev" > "$co/packaging/formicaria.sh"
            printf '#!/bin/sh\n' > "$co/target/release/fm-serve"; chmod +x "$co/target/release/fm-serve"
        }
        install_release() {
            mkdir -p "$co/target/app/program" "$co/target/app/.fm-backup-previous"
            for d in program .fm-backup-previous; do
                printf '#!/bin/sh\n' > "$co/target/app/$d/fm-serve"; chmod +x "$co/target/app/$d/fm-serve"
            done
            touch -d '2 minutes ago' "$co/target/release/fm-serve"
            touch "$co/target/app/.fm-installed"
        }
        dev_run() { FM_ADDR=127.0.0.1:1 bash "$co/packaging/formicaria.sh" 2>&1 | tail -1; }
        expect_dev() {
            if [ "$2" != "$3" ]; then
                echo "  FAIL: $dev, $1: expected '$3', got '$2'."
                fail=1
            fi
        }
        setup_checkout
        expect_dev "with nothing installed" "$(dev_run)" "LAUNCHED target/release/fm-serve"
        install_release
        expect_dev "with a release installed" "$(dev_run)" "LAUNCHED target/app/program/fm-serve"
        [ "$(cat "$co/target/app/.fm-attempts" 2>/dev/null)" = 1 ] \
            || { echo "  FAIL: $dev does not count a start of the installed release."; fail=1; }
        # Three starts that never got far enough to clear the count: the kept program comes back.
        echo 3 > "$co/target/app/.fm-attempts"
        expect_dev "after three failed starts" "$(dev_run)" "LAUNCHED target/app/program/fm-serve"
        [ ! -e "$co/target/app/.fm-backup-previous" ] \
            || { echo "  FAIL: $dev did not put the kept program back after three failed starts."; fail=1; }
        # Failing again with nothing left to put back: the build made here, and the install is gone.
        echo 3 > "$co/target/app/.fm-attempts"
        expect_dev "with nothing left to put back" "$(dev_run)" "LAUNCHED target/release/fm-serve"
        [ ! -e "$co/target/app" ] || { echo "  FAIL: $dev left a dead install in place."; fail=1; }
        # A build made after the install wins, and removes what was installed.
        setup_checkout; install_release; touch "$co/target/release/fm-serve"
        sleep 0.05; touch "$co/target/release/fm-serve"
        expect_dev "after building again" "$(dev_run)" "LAUNCHED target/release/fm-serve"
        [ ! -e "$co/target/app" ] || { echo "  FAIL: $dev kept an install older than the build."; fail=1; }
    fi

    # 6. The launcher must announce its generation, or the app refuses to update itself at all.
    if ! grep -q 'FM_LAUNCHER=2' "$launcher"; then
        echo "  FAIL: $launcher does not set FM_LAUNCHER=2, so the app will refuse to self-update."
        fail=1
    fi
    for l in "packaging/launcher/Start formicaria.command" \
             "packaging/launcher/Start formicaria.vbs" \
             "packaging/launcher/Start formicaria (show messages).bat"; do
        if ! grep -q 'FM_LAUNCHER' "$l" || ! grep -q '\.fm-backup-' "$l" \
           || ! grep -q '\.fm-attempts' "$l"; then
            echo "  FAIL: $l is missing the rescue preamble, the start counter, or FM_LAUNCHER."
            echo "        All four launchers must carry all three, or one platform has no way back."
            fail=1
        fi
    done
    rm -rf "$rescue_tmp"
fi

echo "[check] the release manifest is built, signed and wired the way the updater reads it..."
# **The updater's trust root, rehearsed rather than asserted** (`decisions.md#toolchain`, 2026-09-11).
# A real run of the two scripts over fake artifacts, checked against the shape `fm_update::Manifest`
# parses; a real Ed25519 signature from a throwaway key; and a manifest changed after signing that must
# stop verifying. The Rust half — that `ring` accepts what `openssl` signs — is pinned by a fixture in
# `crates/fm-update`. And the workflow must keep the key-holding job free of any toolchain.
if ! command -v openssl >/dev/null 2>&1; then
    echo "  FAIL: openssl is not on PATH, so the release signing cannot be rehearsed."
    echo "        It comes from pixi's default environment — are you inside 'pixi run'?"
    fail=1
else
    rel_tmp=$(mktemp -d)
    mkdir -p "$rel_tmp/dist"
    printf 'linux'    > "$rel_tmp/dist/formicaria-v9.9.9-linux-x86_64.tar.gz"
    printf 'windows!' > "$rel_tmp/dist/formicaria-v9.9.9-windows-x86_64.zip"
    printf 'apk'      > "$rel_tmp/dist/formicaria-v9.9.9-android-arm64.apk"
    printf 'x'        > "$rel_tmp/dist/unsigned-android-arm64.apk"
    if ! sh ci/release-manifest.sh "$rel_tmp/dist" v9.9.9 >/dev/null 2>&1; then
        echo "  FAIL: ci/release-manifest.sh could not write a manifest for three ordinary artifacts."
        fail=1
    elif ! python3 - "$rel_tmp/dist" <<'PY'
import hashlib, json, os, re, sys
d = sys.argv[1]
m = json.load(open(os.path.join(d, "formicaria-v9.9.9.manifest.json")))
bad = []
if m.get("version") != "v9.9.9":
    bad.append("version")
arts = m.get("artifacts", [])
names = sorted(a["file"] for a in arts)
want = ["formicaria-v9.9.9-android-arm64.apk", "formicaria-v9.9.9-linux-x86_64.tar.gz",
        "formicaria-v9.9.9-windows-x86_64.zip"]
if names != want:
    bad.append(f"files {names} (an unsigned intermediate must never be listed)")
for a in arts:
    data = open(os.path.join(d, a["file"]), "rb").read()
    if a.get("sha256") != hashlib.sha256(data).hexdigest():
        bad.append(f"sha256 of {a['file']}")
    if a.get("size") != len(data):
        bad.append(f"size of {a['file']}")
    stem = re.sub(r"\.(tar\.gz|zip|apk|ipa)$", "", a["file"])
    if a.get("target") != stem[len("formicaria-v9.9.9-"):]:
        bad.append(f"target of {a['file']}")
if bad:
    print("  FAIL: the manifest does not match what fm_update::Manifest parses: " + "; ".join(bad))
    sys.exit(1)
PY
    then
        fail=1
    fi
    for not_a_release in v1.2.3-rc1 dev-3493b4a 1.2.3 v1.2; do
        if sh ci/release-manifest.sh "$rel_tmp/dist" "$not_a_release" >/dev/null 2>&1; then
            echo "  FAIL: release-manifest.sh accepted '$not_a_release', a version the updater refuses."
            fail=1
        fi
    done
    openssl genpkey -algorithm ed25519 -out "$rel_tmp/k.pem" 2>/dev/null
    m="$rel_tmp/dist/formicaria-v9.9.9.manifest.json"
    if ! FM_RELEASE_KEY="$rel_tmp/k.pem" sh ci/release-sign.sh "$m" >/dev/null 2>&1; then
        echo "  FAIL: ci/release-sign.sh could not sign a manifest with a valid key."
        fail=1
    elif [ "$(wc -c < "$m.sig" | tr -d ' ')" != 64 ]; then
        echo "  FAIL: the signature is not 64 raw bytes, which is what fm_update::verify reads."
        fail=1
    else
        openssl pkey -in "$rel_tmp/k.pem" -pubout -out "$rel_tmp/k.pub" 2>/dev/null
        printf ' ' >> "$m"
        if openssl pkeyutl -verify -pubin -inkey "$rel_tmp/k.pub" -rawin -in "$m" -sigfile "$m.sig" >/dev/null 2>&1; then
            echo "  FAIL: a manifest changed after signing still verified."
            fail=1
        fi
    fi
    rm -rf "$rel_tmp"
fi
if ! python3 - <<'PY'
import sys, yaml
jobs = yaml.safe_load(open(".github/workflows/release.yml"))["jobs"]
bad = []
for name in ("manifest", "manifest-sign"):
    if name not in jobs:
        bad.append(f"there is no '{name}' job")
sign = jobs.get("manifest-sign", {})
text = yaml.safe_dump(sign)
for toolchain in ("setup-pixi", "pixi run", "cargo", "rust-cache", "setup-node"):
    if toolchain in text:
        bad.append(f"manifest-sign uses '{toolchain}' — the job holding the key must run no toolchain")
if sign and not any(st.get("if") == "always()" and "shred" in (st.get("run") or "")
                    for st in sign.get("steps", [])):
    bad.append("manifest-sign has no 'if: always()' step that shreds the key")
if "manifest-sign" not in (jobs.get("attach", {}).get("needs") or []):
    bad.append("'attach' does not wait for manifest-sign, so the signature would not be published")
if bad:
    print("  FAIL: " + "\n        ".join(bad))
    sys.exit(1)
PY
then
    fail=1
fi

echo "[check] the release sheet points at paths the release actually stages..."
# The archive's README is read by the one person who can check nothing: someone holding a .zip,
# offline, with no way to discover that a folder was renamed after the sheet was written. This is
# the docs/context router check one layer out, and the difference is who pays — a stale router
# costs a maintainer one grep, a stale release sheet costs a user the app.
#
# The chain has three links since 2026-08-28, because a tester opened `manual/`, met ~50 files and
# could not tell which to click:
#     README.txt  ->  Manual.html  ->  manual/index.html
# Each link is checked against the step that actually stages it. Break any one and the user lands
# on a path that is not there.
if ! grep -qF 'Manual.html' packaging/README-release.txt; then
    echo "  FAIL: packaging/README-release.txt no longer sends the reader to Manual.html —"
    echo "        which is the only unambiguous way into the manual from an unzipped folder."
    fail=1
fi
if ! grep -qF 'manual/index.html' packaging/launcher/Manual.html; then
    echo "  FAIL: packaging/launcher/Manual.html no longer points at manual/index.html, so the"
    echo "        one door into the manual opens onto nothing."
    fail=1
fi
# The update script belongs in the same chain, and the stake is higher than a broken link: the
# sheet tells someone whose notes are in another folder to double-click it. Promised and not
# staged, they are left copying folders by hand at exactly the moment they believe their work is
# gone. The base name only — the extension differs per platform.
for p in 'manual/index.html' 'manual/source' 'Manual.html' 'README.txt' 'Update from an older folder'; do
    # The staging lives in `desktop.yml` since 2026-10-13, which `release.yml` calls. Reading the
    # release file here passed for three of these five after the move, on the strength of the
    # words in its release notes: a guard satisfied by prose about the thing.
    if ! grep -qF "$p" .github/workflows/desktop.yml; then
        echo "  FAIL: .github/workflows/desktop.yml no longer stages $p, but the release still"
        echo "        promises it. Change both, or neither."
        fail=1
    fi
done

# **A media query adds no specificity — so a base rule can silently beat one.**
#
# The view rail shipped invisible at every width and nobody noticed for two commits. It had
# `display: flex` inside `@media (min-width: 60rem)` and `display: none` in a base rule *later* in
# the file. Equal specificity, so the later one won, everywhere. jsdom applies no CSS, so the
# component test that finds those buttons passed the whole time; grepping the bundle for the class
# name only proved the markup shipped.
#
# The rule this encodes: the rail is visible by default and hidden in exactly one place — the
# narrow media query. A bare `display: none` on it is the bug coming back.
if [ -f ui/src/App.svelte ]; then
    if awk '/^  \.panel-views \{/,/^  \}/' ui/src/App.svelte | grep -q 'display: none'; then
        echo "  FAIL: .panel-views has a bare 'display: none' outside a media query. That ties with"
        echo "        the media rule and wins on source order — which is how the rail shipped"
        echo "        invisible. Hide it in the narrow @media block instead."
        fail=1
    fi
fi

# **The chrome's placement is a fact about the window, not about the arrangement.**
#
# The sibling of the check above, and the same lesson from the other side. `[data-layout='single']
# .topbar .icon-btn { display: none }` outranked the rule that shows Help, Settings and the panel
# toggle in the wide panel — so choosing one-view-at-a-time on a desktop silently deleted three
# controls from the rail. Nobody hit it while `auto` was the default and almost nobody picked
# `single`; making `single` the default would have shipped it to everyone on first launch. jsdom
# applies no CSS, so no component test can see this.
#
# The rule: which panes are *visible* is the arrangement's business (`--cell`, `--viewbar`, set in
# one block). Where the chrome *sits*, and what it can afford to show, is the window's — say it in
# the width media query, where it applies whatever the user chose.
echo "[check] the chrome is placed by window width, never by the chosen arrangement..."
if [ -f ui/src/App.svelte ]; then
    if grep -nE "\[data-layout='(single|tiled)'\] \.(topbar|icon-btn|save-label|panel-views)" ui/src/App.svelte; then
        echo "  FAIL: a chrome rule above is keyed on the arrangement instead of the window width."
        echo "        That is how the desktop rail lost Help, Settings and its collapse toggle."
        echo "        Put it in the @media (max-width: 59.999rem) block instead."
        fail=1
    fi
fi

# **A later same-specificity rule must not reset the safe area with a shorthand.**
#
# The third arrival of one lesson. Twice it came through `display` — the view rail that shipped
# invisible, and the chrome rule that would have deleted Help and Settings from the desktop — and
# both have guards above. This time it came through `padding`: `.topbar` had
# `padding: … max(var(--safe-bottom), …) …` in the 59.999rem block and a bare
# `padding: 0.4rem 0.5rem` in the 40rem block. A phone matches both, media queries add no
# specificity, so the shorthand won and reset all four sides — leaving 6.4px of clearance under a
# 47px navigation bar. Back up, "get their changes" and Settings could not be tapped at all, and
# the rule that broke it had been correct for six weeks before the bar moved to the bottom.
#
# The rule: inside a narrower `.topbar` rule, set padding with longhands. The bottom belongs to the
# one rule that knows about the inset.
echo "[check] every menu and list of choices is placed by popup, so it stays on the screen..."
# **Nothing that opens may fall outside the visible screen** — the owner's standing rule, said "for the
# nth time" on 2026-09-11, the day it broke three ways: ＋ Media's menu half off the left of a phone, the
# note ＋ window cut off by its own note, and the list of open windows pushed off the right edge by a
# long note name. Each popup had placed itself, each from a different guess. `ui/src/lib/popup.ts`
# places them all from what it measures, in the top layer, capped to the screen; this refuses a menu or
# a list of choices that does not use it. jsdom sees no layout, so no component test can catch this.
if ! python3 - <<'PY'
import pathlib, re, sys
bad = []
for path in sorted(pathlib.Path("ui/src").rglob("*.svelte")):
    text = path.read_text(encoding="utf-8")
    for m in re.finditer(r'role="(menu|listbox)"', text):
        start = text.rfind("<", 0, m.start())
        # The end of the tag: the first '>' outside quotes and outside `{...}` expressions.
        depth, quote, i = 0, None, start + 1
        while i < len(text):
            c = text[i]
            if quote:
                if c == quote:
                    quote = None
            elif c in "\"'" and depth == 0:
                quote = c
            elif c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
            elif c == ">" and depth == 0:
                break
            i += 1
        if "use:popup" not in text[start:i + 1]:
            line = text.count("\n", 0, start) + 1
            bad.append(f"{path}:{line}: a {m.group(0)} element without use:popup")
if bad:
    print("  FAIL: a popup that places itself can fall off the screen —")
    for b in bad:
        print("        " + b)
    sys.exit(1)
PY
then
    fail=1
fi

echo "[check] every icon a pane names exists in the icon set..."
# `Icon.svelte` renders **nothing** for a name it does not know, and the bottom bar falls back to a
# dot — so a typo in `panes.ts` is a silently blank control, not an error. The same class of failure
# as the `gear` bug that file already records: "a path written without its `<path>` wrapper renders
# nothing at all. Caught by screenshotting the emulator."
#
# Here rather than in `panes.test.ts` because reading `Icon.svelte` needs `node:fs`, and the UI's
# tsconfig carries no node types; adding them to type one assertion is the wrong trade. Cross-file
# agreement is what this script is for — the attachment ceiling is checked the same way. The two
# halves that need no file read (the picker's icon differs from every pane's, and no two panes
# share one) stay as unit tests.
known_icons=$(grep -oE '^ {4}[A-Za-z][A-Za-z0-9]*:' ui/src/lib/Icon.svelte | tr -d ' :')
named_icons=$(grep -oE "icon: '[a-zA-Z0-9-]+'" ui/src/lib/panes.ts | sed "s/icon: '//; s/'//"
              grep -oE "VIEWS_MENU_ICON = '[a-zA-Z0-9-]+'" ui/src/lib/panes.ts | sed "s/.*= '//; s/'//")
for icon in $named_icons; do
    if ! echo "$known_icons" | grep -qx "$icon"; then
        echo "  FAIL: panes.ts names the icon '$icon', which Icon.svelte's ICONS does not define."
        echo "        Icon.svelte renders nothing for an unknown name, so this ships as a blank"
        echo "        control rather than an error. Add the glyph, or fix the name."
        fail=1
    fi
done

echo "[check] a narrow-width hide outranks the utility class that shows it..."
# **A media query adds no specificity.** So `.panel-toggle { display: none }` inside a width query
# and `.icon-btn { display: grid }` at the top level TIE, and the winner is whichever sits later in
# the file. `.icon-btn` is ~300 lines below, so it won: the collapse chevron rendered on every phone
# and did nothing there, because a bar has no panel to collapse. Reported 2026-09-08 — "the right
# most lower arrow in the lower bar after the wheel of settings is not doing anything."
#
# This is the *second* instance. `App.svelte` already carries a comment explaining the identical
# failure for `.panel-views` — "at wide widths they tied and the later one won. The rail never
# rendered, at any width, from the day it was added" — so the lesson was written down and not
# applied to the button beside it. Hence a check rather than a third comment.
#
# Scoped to elements that carry `icon-btn`, because that is the class in this file which sets
# `display` on something a width query also wants to hide. A bare hide on a class with no such
# rival (`.save-label`) is fine and is not flagged: the rule is "outrank your rival", not "always
# qualify". Nothing else can catch this — jsdom applies no CSS, so the tests that find these
# buttons cannot tell you they are visible.
util_classes=$(grep -o 'class="[^"]*icon-btn[^"]*"' ui/src/App.svelte \
               | tr ' "' '\n\n' | grep -vE '^(class=|icon-btn|)$' | sort -u)
for c in $util_classes; do
    if awk -v cls=".$c" '
        /@media/ { inmedia = 1; mdepth = depth }
        {
          line = $0; sub(/^[ \t]+/, "", line)
          if (line ~ /\{[ \t]*$/ && line !~ /^@/) { sel = line; sub(/[ \t]*\{[ \t]*$/, "", sel) }
          if (inmedia && line ~ /display:[ \t]*none/ && sel == cls) { print FNR; found = 1 }
          n = gsub(/\{/, "{"); m = gsub(/\}/, "}"); depth += n - m
          if (inmedia && depth <= mdepth) inmedia = 0
        }
        END { exit !found }' ui/src/App.svelte; then
        echo "  FAIL: '.$c' is hidden by a bare one-class rule inside a @media, on an element that"
        echo "        also carries .icon-btn — which sets 'display' at equal specificity. The two"
        echo "        tie and source order decides, which is how the collapse chevron shipped"
        echo "        visible-but-dead on every phone. Qualify it (e.g. '.topbar .$c')."
        fail=1
    fi
done

echo "[check] the touch floor for the top inset still clears a real camera cutout..."
# **A number that was picked, then measured.** The coarse-pointer fallback for `--safe-top` was
# 1.75rem = 28px, chosen before anyone held a device against it. A user's phone reports
# `DisplayCutout insets=Rect(0, 130 - 0, 0)` at density 3.25 — a cutout **40 CSS pixels** tall, which
# 28px does not clear.
#
# Note what this check is NOT: it is not the fix for the 2026-09-08 report. That was the Android
# bridge writing `--safe-top: 0px` inline at document start, which outranks this block and so
# disabled the floor rather than falling back to it (`decisions.md`). This guards the last ditch —
# a touch device with no bridge and no working `env()`.
#
# This floor is only reached when the shell has not spoken, which is exactly when nothing else can
# catch it: jsdom applies no CSS, and the failure is invisible on a desktop and on an emulator with
# no cutout. So the one thing that can be checked — that the number is not quietly lowered again —
# is checked here. Measured with a headless viewport at 390x844 with touch emulation on; below
# 2.5rem the top control re-enters the cutout.
floor=$(grep -oE '\-\-safe-top: max\(env\(safe-area-inset-top, 0px\), [0-9.]+rem\)' ui/src/app.css \
        | grep -oE '[0-9.]+rem' | tr -d 'rem')
if [ -z "$floor" ]; then
    echo "  FAIL: could not find the coarse-pointer --safe-top floor in ui/src/app.css."
    echo "        It is what keeps a control out of the camera cutout when the shell has not"
    echo "        reported insets yet. If the shape changed, update this check with it."
    fail=1
elif [ "$(awk -v f="$floor" 'BEGIN { print (f < 2.75) ? 1 : 0 }')" -eq 1 ]; then
    echo "  FAIL: the --safe-top touch floor is ${floor}rem, below the 2.75rem minimum."
    echo "        A measured phone cutout is 40 CSS px; anything under 2.5rem puts a tappable"
    echo "        control under the front camera whenever the shell's insets have not arrived."
    fail=1
fi

echo "[check] the app speaks the user's words, not git's..."
# The rule and the whole rationale live in `ci/plain-words.py`'s docstring and in `decisions.md`
# (2026-09-08, `#ui`): no push/pull/commit/remote/branch in anything a person reads. Its own header
# records that it was verified to FIRE, not merely to pass — 4 injected violations caught, 0 false
# positives — because a wording rule with no check is a wording rule that lasts one session.
if ! python3 ci/plain-words.py ui/src; then
    echo "  FAIL: user-facing text above uses git's vocabulary."
    echo "        Say what it means to someone who keeps notes: sent / not sent yet / saved here /"
    echo "        their changes / where your notes are copied to. Diagnostic detail may keep the"
    echo "        git word — it reaches the user through an interpolated error, which is not scanned."
    fail=1
fi

echo "[check] a narrow .topbar rule must not reset the safe area with a padding shorthand..."
if [ -f ui/src/App.svelte ]; then
    if awk '/@media \(max-width: 40rem\)/,/^  \}$/' ui/src/App.svelte \
        | awk '/^    \.topbar \{/,/^    \}/' \
        | grep -qE '^\s*padding:'; then
        echo "  FAIL: a .topbar rule in the 40rem block uses the 'padding' shorthand. It ties with"
        echo "        the safe-area rule above and wins on source order, resetting the bottom inset"
        echo "        — which is how the bottom bar ended up under the navigation buttons."
        echo "        Use padding-top / padding-inline and leave the bottom to the inset rule."
        fail=1
    fi
fi

# **What `fm-serve` looks for beside itself, the release must stage.**
#
# The assistant resolves `agent-serve` and `models.toml` from `current_exe().parent()` — never from
# `PATH`, never from the cwd. So the archive is the *only* place they can come from, and a release
# that stops staging either one produces an app that reports "this copy did not come with the
# assistant" with nothing wrong in any test. The same shape as the release-sheet check above, and
# the same stake: promised in the code, absent from the archive.
#
# **Comments are stripped before the workflow is searched**, and that is not fussiness: the first
# version of this check passed while the staging was deleted, because the *explanation* above the
# staging line still said "agent-serve". A guard satisfied by prose about the thing is a guard that
# reports on its own documentation.
echo "[check] the release stages what the assistant looks for beside the binary..."
release_code=$(grep -av '^[[:space:]]*#' .github/workflows/desktop.yml)
for p in agent-serve models.toml; do
    if grep -aq "$p" crates/fm-serve/src/agent.rs && ! printf '%s' "$release_code" | grep -aq "$p"; then
        echo "  FAIL: crates/fm-serve/src/agent.rs looks for '$p' beside the running binary, but"
        echo "        .github/workflows/desktop.yml never stages it. A downloaded copy would then"
        echo "        have no assistant at all, and nothing here would fail. Stage it, or stop"
        echo "        looking for it."
        fail=1
    fi
done

# **The phone answers the same status shape as the desktop.**
#
# `SettingsPanel.svelte` is rendered by BOTH shells — the mobile app points its webview at the same
# `ui/dist` — and it reads `st.installed` to decide between a switch and a reason. The phone once
# answered `{enabled, transcribe}` only, so `installed` was `undefined`, `undefined` is falsy, and
# the assistant row printed "not available" with an empty reason **on the one platform where the
# whole stack ships inside the APK**. One component reading two divergent shapes is a defect that
# compiles, ships and shows nothing in any test: jsdom sees neither shell.
echo "[check] the phone's agent_status answers every key the desktop's does..."
if [ -f mobile/src-tauri/src/lib.rs ] && [ -f crates/fm-serve/src/agent.rs ]; then
    for k in installed why transcribe_available enabled transcribe; do
        if ! grep -aq "\"$k\"" mobile/src-tauri/src/lib.rs; then
            echo "  FAIL: mobile/src-tauri/src/lib.rs never names \"$k\", which fm-serve's"
            echo "        /api/agent_status answers and SettingsPanel.svelte reads. The phone and"
            echo "        the desktop render the same component, so a key missing on one side is a"
            echo "        row that renders wrong on that platform only. Add it to agent_status."
            fail=1
        fi
    done
fi

echo "[check] the phone's update_status answers every key the desktop's does, by exact name..."
# The same Settings panel renders both, so a key missing on one side is a row that renders wrong on that
# platform only — the bug the agent_status guard above exists for, one feature over.
if [ -f mobile/src-tauri/src/update.rs ] && [ -f crates/fm-serve/src/update.rs ]; then
    for k in can_check can_install why current available previous can_go_back checking check last_check error progress page updated_by; do
        if ! grep -aq "\"$k\"" crates/fm-serve/src/update.rs; then
            echo "  FAIL: this guard names \"$k\", which fm-serve's update_status no longer answers."
            echo "        Update the list here rather than letting it check a key nobody sends."
            fail=1
        fi
        if ! grep -aq "\"$k\"" mobile/src-tauri/src/update.rs; then
            echo "  FAIL: mobile/src-tauri/src/update.rs never names \"$k\", which the desktop's"
            echo "        update_status answers and SettingsPanel.svelte reads."
            fail=1
        fi
    done
else
    echo "  FAIL: an update module is missing (mobile/src-tauri/src/update.rs or crates/fm-serve/src/update.rs)."
    fail=1
fi
# **`update_body` is a command too — it saves a note.** A route matched by the prefix `update_` would
# swallow every edit on whichever platform did it, silently, and look like a save that did nothing.
if grep -nE 'starts_with\("update' mobile/src-tauri/src/lib.rs mobile/src-tauri/src/update.rs crates/fm-serve/src/update.rs crates/fm-serve/src/main.rs 2>/dev/null; then
    echo "  FAIL: an update command is matched by prefix. 'update_body' saves a note and starts with"
    echo "        'update_' too. Match the update commands by their exact names."
    fail=1
fi
upd_dep=$(grep -E '^fm-update[[:space:]]*=' mobile/src-tauri/Cargo.toml 2>/dev/null || true)
if [ -z "$upd_dep" ] || ! printf '%s' "$upd_dep" | grep -q 'optional = true'; then
    echo "  FAIL: fm-update must be an optional dependency of the mobile shell, behind its 'update' feature."
    fail=1
fi
if ! grep -B1 -E '^[[:space:]]*mod update;' mobile/src-tauri/src/lib.rs | grep -q 'cfg(update_shell)'; then
    echo "  FAIL: 'mod update;' in mobile/src-tauri/src/lib.rs must be gated by #[cfg(update_shell)],"
    echo "        or iOS compiles an installer path it has no way to use."
    fail=1
fi

# **The attachment ceiling is one number, written twice.**
#
# `GIT_ASSETS_CEILING` is the largest attachment this app will put into git. Rust is the
# authority — it refuses the setting and clamps the staging walk — and `ui/src/lib/size.ts` holds
# a copy purely so the form can warn before the backend refuses. If the two drift, the UI either
# warns about a limit that is fine or accepts one the backend will reject, and the user meets the
# disagreement as an error they cannot act on. There is no git-lfs here, so this number is what
# stands between an attachment and a push that fails after the commit is already made.
echo "[check] the release notes come from the tag object, not the commit..."
# ---------------------------------------------------------------------------------------------
# **The release message lives in the annotated tag, and for five releases it was silently thrown
# away.** `actions/checkout` fetches `+<commit-sha>:refs/tags/<tag>` — the commit, not the tag —
# so the local tag is lightweight, and `git tag -l --format='%(contents)'` on a lightweight tag
# returns the *commit's* message. v0.3.0 through v0.5.1 all published their `chore(release):`
# commit message, Co-Authored-By trailers included, in place of the notes written for them.
#
# It went unnoticed because the mechanism was documented, the annotation really was written every
# time, and reading it back **locally** works perfectly — the failure only exists on the runner.
# So this checks the one line that makes the runner behave like a laptop.
if [ -f .github/workflows/release.yml ] && grep -q "%(contents)" .github/workflows/release.yml; then
    if ! grep -q 'git fetch .*refs/tags/\${TAG}:refs/tags/\${TAG}' .github/workflows/release.yml; then
        echo "  FAIL: release.yml reads the tag annotation but never fetches the tag object."
        echo "        actions/checkout leaves a LIGHTWEIGHT tag, whose %(contents) is the commit"
        echo "        message — so the release would publish a developer commit at users."
        echo "        Restore: git fetch --force --no-tags origin \"refs/tags/\${TAG}:refs/tags/\${TAG}\""
        fail=1
    fi
    if ! grep -q 'git cat-file -t' .github/workflows/release.yml; then
        echo "  FAIL: release.yml does not verify the tag is annotated before using its contents."
        echo "        Without that check a lightweight tag silently republishes the commit message."
        fail=1
    fi
fi

echo "[check] the published signing fingerprint agrees everywhere it appears..."
# ---------------------------------------------------------------------------------------------
# **A stale fingerprint is worse than none.** It is the one fact a first-time installer is told to
# check by hand, and the whole value of it is that a mismatch means *stop*. Publish a wrong one and
# either people learn to ignore the check, or somebody refuses a genuine download.
#
# `android/signing-certificate.sha256` is the single source. `ci/android-release.sh` refuses to ship
# an APK whose certificate does not match it, and `release.yml` reads the same file into the release
# body rather than keeping a copy. The manual is the one place that must repeat the literal digest,
# because a reader offline in a `.zip` cannot follow an indirection — so that copy is checked here.
if [ -f android/signing-certificate.sha256 ]; then
    want=$(sed -n 's/^sha256[[:space:]]*//p' android/signing-certificate.sha256 | tr -d '[:space:]')
    if [ -z "$want" ]; then
        echo "  FAIL: android/signing-certificate.sha256 has no 'sha256 <digest>' line."
        fail=1
    elif ! grep -q "$want" docs/src/user/android.md 2>/dev/null; then
        echo "  FAIL: docs/src/user/android.md does not carry the signing fingerprint from"
        echo "        android/signing-certificate.sha256 ($want)."
        echo "        The manual tells users to check a download against it, so a copy that has"
        echo "        drifted teaches them the check is noise. Update the page, or find out why"
        echo "        the certificate changed before you touch either."
        fail=1
    fi
    # And the workflow must read the file rather than grow a third copy that can rot.
    if grep -q "$want" .github/workflows/release.yml 2>/dev/null; then
        echo "  FAIL: .github/workflows/release.yml hardcodes the signing fingerprint. Read it from"
        echo "        android/signing-certificate.sha256 instead — one source, no drift."
        fail=1
    fi
fi

echo "[check] the attachment ceiling agrees between Rust and the UI..."
rs_ceiling=$(grep -aoE 'pub const GIT_ASSETS_CEILING: u64 = [0-9_]+' crates/fm-core/src/descriptor.rs \
    | grep -aoE '[0-9_]+$' | tr -d _)
ts_ceiling=$(grep -aoE 'export const GIT_ASSETS_CEILING = [0-9_]+' ui/src/lib/size.ts \
    | grep -aoE '[0-9_]+$' | tr -d _)
if [ -z "$rs_ceiling" ] || [ -z "$ts_ceiling" ]; then
    echo "  FAIL: could not read GIT_ASSETS_CEILING from both sides."
    echo "        Rust: '${rs_ceiling:-<not found>}' (crates/fm-core/src/descriptor.rs)"
    echo "        UI:   '${ts_ceiling:-<not found>}' (ui/src/lib/size.ts)"
    echo "        If either constant was renamed or reshaped, update this check with it."
    fail=1
elif [ "$rs_ceiling" != "$ts_ceiling" ]; then
    echo "  FAIL: the attachment ceiling disagrees — Rust says $rs_ceiling, the UI says $ts_ceiling."
    echo "        Rust is the authority (it refuses the setting and clamps the staging walk); the"
    echo "        UI copy exists only to warn first. Make ui/src/lib/size.ts match descriptor.rs."
    fail=1
fi

# **An overlay panel is bounded by the visible viewport, and it scrolls.**
#
# Every dialog in this app is `position: fixed` inside `.app`, which is `height: 100dvh;
# overflow: hidden` — the document itself never scrolls. So an overlay that outgrows the screen
# has no fallback whatsoever: its bottom rows are unreachable, on a phone and on a short desktop
# window alike. `BackupPanel` shipped with neither a `max-height` nor an `overflow` and the thing
# you could not reach was its primary button. `SettingsPanel` and the shared `.sheet` had the cap
# but wrote it in `vh`, which is the *tallest* the viewport ever gets — so with the URL bar out or
# the keyboard up they were still taller than the screen.
#
# Two rules, one grep each. Both are invisible to the test suite: jsdom computes no layout, so
# nothing in `ui/src` can assert a height or an overflow.
#
# Scope, stated rather than implied. The first sweeps `*.svelte` only — `app.css`'s
# `.read .asset-pdf { height: 70vh }` is a deliberate exception: it sizes an iframe *inside* an
# already-scrolling pane, not a surface bounded by the viewport. The second is a file-level
# grep, so it proves a panel component declares a scrollport *somewhere*, not that the right
# element carries it; it catches the defect that shipped (none at all), not a misplaced one.
# `-a` on every sweep below, and it is not decoration: `SkippedPanel.svelte` carried a literal
# NUL byte in a template literal, which made it `data` to `file(1)` — and **grep skips a binary
# file in silence**. This guard passed over it clean while it held a `76vh`. Any grep over
# `ui/src` that omits `-a` is making a claim it has not checked.
echo "[check] an overlay panel caps its height in dvh, not vh..."
if grep -ranE '^\s*(max-)?height:[^;]*[0-9]vh' ui/src --include='*.svelte' >/dev/null; then
    echo "  FAIL: an overlay caps its height in 'vh'. '100vh' is the tallest the viewport ever"
    echo "        gets, so with a retracting URL bar or an on-screen keyboard the panel is taller"
    echo "        than what you can see and its last rows are unreachable. Use the shared"
    echo "        overlay pattern in app.css ('max-height: 100%' inside a 100dvh layer), or 'dvh'."
    grep -ranE '^\s*(max-)?height:[^;]*[0-9]vh' ui/src --include='*.svelte'
    fail=1
fi

echo "[check] every overlay panel has somewhere to scroll..."
# `BackupPanel` left this list on 2026-10-15: it is no longer an overlay but a section drawn inside
# Settings (`decisions.md#ui`), whose own scroll surface is the one checked here.
for f in ui/src/lib/SettingsPanel.svelte \
         ui/src/lib/HelpPanel.svelte ui/src/lib/SkippedPanel.svelte; do
    [ -f "$f" ] || continue
    if ! grep -qaE '^\s*overflow(-y)?:\s*(auto|scroll)' "$f"; then
        echo "  FAIL: $f is a fixed overlay with no 'overflow: auto' anywhere. Inside"
        echo "        '.app' (overflow: hidden) that means its content past the fold cannot be"
        echo "        reached by any gesture. Give the panel 'max-height: 100%' inside the"
        echo "        overlay's 100dvh box, and 'overflow-y: auto' — one scroll surface, on the panel."
        fail=1
    fi
done

# **The Appearance form is a list of tokens, never a language.**
#
# It re-values design tokens; it must never grow the ability to invent one, or write a selector or
# a media query — that is the query-builder this project has refused twice, arriving through the
# other door. The mechanical form of that rule: the token names the form can write live in
# `appearance.ts`'s SUPPORTED, and the component never names one in its own logic. (Its `<style>`
# block consumes tokens like any component, and its help text prints a few as examples; only the
# script is checked, because that is where a hardcoded list would actually take effect.)
if [ -f ui/src/lib/Appearance.svelte ]; then
    if awk '/<script/,/<\/script>/' ui/src/lib/Appearance.svelte | grep -qE -- '--[a-z]'; then
        echo "  FAIL: Appearance.svelte names a design token in its script. The set the form can"
        echo "        write belongs in appearance.ts (SUPPORTED), so the closed list has one home."
        fail=1
    fi
    if ! grep -q "SUPPORTED" ui/src/lib/appearance.ts; then
        echo "  FAIL: appearance.ts no longer declares SUPPORTED — the form's closed list is gone."
        fail=1
    fi

    # **A theme wins in light mode too** (2026-10-18). The built-in palettes were
    # `:root[data-theme=…]`, more specific than a theme's `:root`, so in light mode every colour a
    # theme set was ignored. A palette block must sit at zero specificity, wrapped in `:where()`; the
    # shapes that outrank a theme are `:root,` and `:root[data-theme=…] {` opening a block.
    outranked=$(grep -nE "^:root(\[data-theme=[^]]*\])? *,|^:root\[data-theme=[^]]*\] *\{" ui/src/app.css)
    if [ -n "$outranked" ]; then
        echo "  FAIL: a built-in palette in ui/src/app.css outranks a user theme: $outranked"
        echo "        Wrap it in :where() so a theme's :root always wins, in dark and in light."
        fail=1
    fi

    # The manual promises these names will not move under a theme author. A promise the code has
    # quietly stopped keeping is worse than no promise, so the two lists are compared rather than
    # trusted: every token in SUPPORTED must appear in the page, and vice versa.
    missing=$(
        sed -n "/export const SUPPORTED/,/^];/p" ui/src/lib/appearance.ts |
            grep -oE "'[a-z0-9-]+'" | tr -d "'" |
            while read -r t; do
                grep -qF -- "\`--$t\`" docs/src/user/appearance.md || echo "$t"
            done
    )
    if [ -n "$missing" ]; then
        echo "  FAIL: the manual's token list is missing: $(echo "$missing" | tr '\n' ' ')"
        echo "        docs/src/user/appearance.md must list every name in appearance.ts SUPPORTED."
        fail=1
    fi
    extra=$(
        grep -oE '`--[a-z0-9-]+`' docs/src/user/appearance.md | tr -d '`' | sed 's/^--//' | sort -u |
            while read -r t; do
                sed -n "/export const SUPPORTED/,/^];/p" ui/src/lib/appearance.ts |
                    grep -qE "'$t'" || echo "$t"
            done
    )
    if [ -n "$extra" ]; then
        echo "  FAIL: the manual promises names the app does not support: $(echo "$extra" | tr '\n' ' ')"
        fail=1
    fi
fi

echo "[check] every link into the manual lands on a page and a heading that exist..."
# The assistant chapter is Myrme's, generated (gitignored) from the pin: write it before reading it.
sh ci/myrme-manual.sh || { echo "  FAIL: could not write the assistant chapter from Myrme."; fail=1; }
# **A "How this works" that opens the top of a page, or nothing, is the Help that 404s in a quieter
# form** (2026-10-18). Each `<ManualLink page="user/x.html" section="id">` must name a page of the
# book and, when it names a section, a heading on that page that mdBook turns into that id (lower
# case, punctuation dropped, each space a dash).
man_fail=$(mktemp)
for f in $(grep -rl "<ManualLink" ui/src --include=*.svelte); do
    grep -oE '<ManualLink page="[^"]+"( section="[^"]+")?' "$f" | while read -r tag; do
        page=$(echo "$tag" | sed -E 's/.*page="([^"]+)".*/\1/')
        section=$(echo "$tag" | grep -oE 'section="[^"]+"' | sed -E 's/section="([^"]+)"/\1/')
        md="docs/src/${page%.html}.md"
        if [ ! -f "$md" ]; then
            echo "  FAIL: $f links to $page, but $md does not exist"
            echo "        (a link the manual cannot answer)"
            echo x > "$man_fail"
            continue
        fi
        [ -n "$section" ] || continue
        ids=$(grep -E '^#{1,6} ' "$md" | sed -E 's/^#+ +//' | tr 'A-Z' 'a-z' \
            | sed -E 's/[^a-z0-9 _-]//g; s/ /-/g')
        if ! printf '%s\n' "$ids" | grep -qxF -- "$section"; then
            echo "  FAIL: $f links to $page#$section, but no heading in $md becomes that id"
            echo x > "$man_fail"
        fi
    done
done
[ -s "$man_fail" ] && fail=1
rm -f "$man_fail"

# The first notes a new user reads have to actually be in the archive. They are also the files whose
# failure is guaranteed to be invisible: the note loader is tolerant by design, so a note that does
# not parse does not error — it disappears, and the newcomer opens an empty notebook. `welcome_note.rs`
# proves the tutorials parse; this proves the release still puts them where the app will look.
if ! grep -qF 'crates/fm-app/src/shipped/tutorials/*.md' .github/workflows/desktop.yml; then
    echo "  FAIL: desktop.yml no longer stages the tutorials into the vault. A first-time user"
    echo "        would open an empty notebook with nothing telling them what to do."
    fail=1
fi
if ! ls crates/fm-app/src/shipped/tutorials/*.md >/dev/null 2>&1; then
    echo "  FAIL: crates/fm-app/src/shipped/tutorials holds no note, but desktop.yml stages it."
    fail=1
fi

# The top level is the whole point of the 2026-08-28 repackaging: a first-time user must meet a
# door, not an inventory. `program/` is where the machinery went, and a binary copied back to the
# top level would quietly undo that — with nothing failing, because the launcher would still work
# on the developer's machine where they never looked at the folder.
if ! grep -qF 'stage/${DIR}/program/' .github/workflows/desktop.yml; then
    echo "  FAIL: desktop.yml no longer stages the binaries under program/. The archive's top"
    echo "        level is what a non-technical user sees; keep it a door, not an inventory."
    fail=1
fi

echo "[check] the libgit2 exception stays scoped to devices with no git binary..."
# `deny.toml` names one licence exception, and **nothing else defends its scope**. `cargo deny`
# reports `licenses ok` for libgit2 and always will: `libgit2-sys` declares "MIT OR Apache-2.0",
# saying nothing about the ~230k lines of GPL C it vendors, and `[[licenses.clarify]]` was tried
# and removed because it never fires. So the whole gate on widening it is documentary — which is
# exactly how scope drifts with nothing red.
#
# The boundary, as of 2026-08-28 (`decisions.md#git`): libgit2 ships where there is **no git
# binary** — Android, and Windows, which ships none. Linux and macOS desktops overwhelmingly have
# git, keep the subprocess backend, and must not pay for a vendored C library they never call.
#
# Checked against those two targets **explicitly, not against the host**: `pixi run ci` also runs
# on the Windows runner via `cross.yml`, where a host-resolved tree legitimately contains git2.
if command -v cargo >/dev/null 2>&1; then
    for target in x86_64-unknown-linux-gnu aarch64-apple-darwin; do
        for crate in fm-serve fm-cli; do
            if cargo tree -p "$crate" -e normal --target "$target" 2>/dev/null | grep -q 'git2 v'; then
                echo "  FAIL: $crate pulls git2 for $target, where a git binary is expected to exist."
                echo "        Widening the exception again is allowed — but move deny.toml's wording"
                echo "        and write the dated decisions.md#git entry first, because no other gate"
                echo "        here will notice (cargo deny cannot see libgit2's licence, and never"
                echo "        will)."
                fail=1
            fi
        done
    done
    # Windows is supposed to be INSIDE the exception now. If it stops pulling git2, the Windows
    # backup path has silently reverted to "git is not installed" — the bug this fixed.
    if ! cargo tree -p fm-serve -e normal --target x86_64-pc-windows-msvc 2>/dev/null | grep -q 'git2 v'; then
        echo "  FAIL: fm-serve does NOT pull git2 for Windows. Windows ships no git binary, so this"
        echo "        is a build with no history, no backup and no collaboration — see"
        echo "        decisions.md#git. (Or this check can no longer see what it measures, in which"
        echo "        case re-anchor it rather than deleting it.)"
        fail=1
    fi
fi

# ---------------------------------------------------------------------------------------------
# The assistant must not be able to keep formicaria alive.
#
# `fm-serve` exits after 90 s with nobody in touch, so closing the tab closes the app — and it
# learned "somebody is here" from any authenticated request. The study agent polls the vault every
# 1–5 s for as long as it runs, so while the assistant was on that window could never close: the
# app held itself open by asking whether it was open, and a multi-GB `llama-server` stayed resident
# with it until the machine was rebooted.
#
# The fix is one header the runner sends and the server checks. It is a **cross-crate agreement
# with no type behind it**: nothing depends on `fm-agent-run` (that is how "the core app never
# learns the agent exists" stays true), so the constant cannot be shared and a rename on one side
# would be silent — the runner would go back to holding the app open, and every test would pass.
# This is that missing compiler.
#
# **Myrme lives in its own repository since 2026-10-18**, so its half is read where Cargo checked out
# the pinned tag — the exact source this build links, which is what the guard is about.
myrme_run=${myrme_src:+$myrme_src/crates/fm-agent-run}
if [ -z "$myrme_run" ] || [ ! -d "$myrme_run" ]; then
    echo "  FAIL: cannot find Myrme's fm-agent-run source through \`cargo metadata\`."
    fail=1
fi
echo "[check] every place that links Myrme pins the same release, and checks the one contract..."
# A release must ship one Myrme: fm-serve, agent-serve and the phone shell each name the tag, and a
# mismatch would put one assistant in the desktop and another in the phone. Only a release tag
# (vX.Y.Z) — a candidate or a branch would change under the app without a commit here.
# `pixi run myrme-bump` moves all three at once. `decisions.md#agent`, 2026-10-18.
myrme_pins=$(sed -n 's/.*formicaria-org\/myrme\.git", tag = "\([^"]*\)".*/\1/p' \
    crates/fm-serve/Cargo.toml crates/agent-serve/Cargo.toml mobile/src-tauri/Cargo.toml | sort -u)
if [ "$(printf '%s\n' "$myrme_pins" | grep -c .)" -ne 1 ]; then
    echo "  FAIL: the Myrme pins differ: $(echo $myrme_pins). Use \`pixi run myrme-bump\`."
    fail=1
elif ! printf '%s' "$myrme_pins" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
    echo "  FAIL: Myrme is pinned to '$myrme_pins', which is not a release tag (vX.Y.Z)."
    fail=1
fi
# The contract is stated once (`fm_app::MYRME_CONTRACT`); each crate that links Myrme must check it.
for f in crates/fm-serve/src/agent.rs mobile/src-tauri/src/agent.rs; do
    if ! grep -q '^fm_app::check_myrme_contract!();' "$f"; then
        echo "  FAIL: $f links Myrme without \`fm_app::check_myrme_contract!();\`: an incompatible"
        echo "        Myrme would then fail on a missing function instead of saying why."
        fail=1
    fi
done

agent_header='X-Formicaria-Agent'
for f in "$myrme_run/src/fmserve.rs" crates/fm-serve/src/main.rs; do
    if ! grep -q "$agent_header" "$f"; then
        echo "  FAIL: $f no longer spells '$agent_header'."
        echo "        The runner sends it and fm-serve checks it; they are the same string in two"
        echo "        crates that cannot import from each other. If it moved, move it in both —"
        echo "        otherwise the assistant silently defeats auto-shutdown again."
        fail=1
    fi
done

# ---------------------------------------------------------------------------------------------
# "Audio transcription" must mean audio gets transcribed — **now Myrme's guard** (2026-10-18).
#
# This compared the speech files `agents/agent-serve.sh` starts whisper on with the Rust that
# predicts it for the settings row. Both now live in Myrme (the script, and `host::Tools::
# speech_staged`), so the comparison is Myrme's test `the_dev_script_and_this_code_name_the_same_
# speech_files`, run by its gate. Moved, not dropped: `decisions.md#agent`, 2026-10-18 (the facade).

# ---------------------------------------------------------------------------------------------
# The front page has to point at the app, and at the right copy of it.
#
# `README.md` is the first thing anyone reads and the only install sheet a *browser* can see — the
# archive's own README is unreachable until after the download. It had drifted three ways at once:
# a releases link to an org that no longer owns the repo (so the download button was broken), a
# `./fm-serve` that moved into `program/` in August, and an `xattr` instruction that exists nowhere
# else in the project. The guard above covers `README-release.txt` and stopped ten lines short of
# the file more people read.
echo "[check] the command reference documents every dispatch arm..."
# ---------------------------------------------------------------------------------------------
# `reference/commands.md` calls itself the full list, and for years it was not: 81 arms, 41
# documented. A reference that is *nearly* complete is one a reader stops trusting, and the way
# it got there is the ordinary way — each new command was justified locally and nothing checked
# the sum. So the sum is checked here.
#
# **Both directions, and the count** (2026-09-05). This used to test membership only — "does the
# arm name appear anywhere in backticks in the document" — which let three things through:
#   * a *documented* command that no longer exists, since nothing looked the other way;
#   * an arm mentioned only in prose, never given a row;
#   * the prose count itself, which said "All 81 of them are below" while there were 85. The doc
#     asserted, in the same sentence, that "`ci/checks.sh` counts the two and fails when they
#     disagree" — and the check did not count. It was wrong about the code *and* wrong about the
#     guard that was supposed to keep it right, which is the failure this whole file exists to
#     prevent.
# Read from the first column of the tables headed "| Command", so a command name in a Notes cell
# or a property name in some other table is not mistaken for a row. A shared row
# (`set_restic_password` / `clear_restic_password`) is still one row, because forcing one each
# would be a formatting rule pretending to be a correctness one.
arms=$(awk 'NR>=505 && /^        "[a-z_0-9]+"( \| "[a-z_0-9]+")* =>/' crates/fm-app/src/dispatch.rs \
       | sed 's/=>.*//' | grep -oE '"[a-z_0-9]+"' | tr -d '"' | LC_ALL=C sort -u)
documented=$(awk '
    /^\| *Command/ { intable=1; next }
    /^\|[-| ]+\|$/ { next }
    /^\|/          { if (intable) print; next }
                   { intable=0 }
  ' docs/src/reference/commands.md \
  | grep -oE '^\| *`[a-z_0-9]+`( */ *`[a-z_0-9]+`)*' | grep -oE '`[a-z_0-9]+`' | tr -d '`' \
  | LC_ALL=C sort -u)

missing=
for arm in $arms; do
    echo "$documented" | grep -qx "$arm" || missing="$missing $arm"
done
if [ -n "$missing" ]; then
    echo "  FAIL: dispatch has arms the command reference gives no row:$missing"
    echo "        docs/src/reference/commands.md says it is the full list. Add a row (or fold the"
    echo "        command into an existing row) so that stays true."
    fail=1
fi

phantom=
for cmd in $documented; do
    echo "$arms" | grep -qx "$cmd" || phantom="$phantom $cmd"
done
if [ -n "$phantom" ]; then
    echo "  FAIL: the command reference documents command(s) dispatch does not have:$phantom"
    echo "        A reference that answers for a command nobody can call is worse than a missing"
    echo "        row — the reader has no way to find out."
    fail=1
fi

# The prose count, which is the part a reader actually believes.
arm_count=$(echo "$arms" | grep -c .)
claimed=$(grep -oE 'All [0-9]+ of them are below' docs/src/reference/commands.md | grep -oE '[0-9]+')
if [ -z "$claimed" ]; then
    echo "  FAIL: commands.md no longer says 'All N of them are below'."
    echo "        Keep the sentence (and the number) — this check reads it."
    fail=1
elif [ "$claimed" != "$arm_count" ]; then
    echo "  FAIL: commands.md says 'All $claimed of them are below'; dispatch has $arm_count arms."
    fail=1
fi

echo "[check] README.md points at the app that actually ships..."
if grep -oE 'github\.com/[A-Za-z0-9_-]+/formicaria\b' README.md | grep -qv '^github\.com/formicaria-org/'; then
    echo "  FAIL: README.md links to formicaria under an account other than formicaria-org."
    echo "        The repository moved to formicaria-org; that link is a 404, and it is the"
    echo "        download button on the front page."
    fail=1
fi
if grep -qE '^\./fm-serve|`\./fm-serve`|\$ \./fm-serve' README.md; then
    echo "  FAIL: README.md tells the reader to run ./fm-serve. Since 2026-08-28 the binaries are"
    echo "        staged under program/ (see release.yml), so that path does not exist in an"
    echo "        unpacked archive."
    fail=1
fi

# ---------------------------------------------------------------------------------------------
# No document may still teach the macOS bypass Apple removed.
#
# Until Sequoia, right-click -> Open let a user past Gatekeeper, and every page we ship said so.
# Apple removed it. The dialog a blocked app now produces offers **Done** and **Move to Trash** —
# so a reader following our instruction, hunting for the "Open" we promised, is looking at a
# destructive button and has been told to expect a dialog and proceed. Documentation that steers a
# first-time user into deleting the product is worse than none, and it is invisible from here
# because nobody in this project runs macOS.
if grep -rniE 'right.?click.{0,40}(and choose|then|->|→).{0,10}\*{0,2}open'         docs/src/user/ packaging/README-release.txt README.md 2>/dev/null         | grep -vi 'removed it\|worked on macOS versions before\|Older instructions' >/dev/null; then
    echo "  FAIL: a shipped document still tells macOS users to right-click and choose Open."
    echo "        Apple removed that bypass in Sequoia; the dialog now offers only Done and"
    echo "        Move to Trash. Point at System Settings -> Privacy & Security -> Open Anyway,"
    echo "        and say plainly not to click Move to Trash."
    fail=1
fi

# Mail is read-only by scope, and this keeps the code from widening it (`decisions.md` 2026-10-09).
# Every Google address in the Gmail transport must be one of the five a read-only reader needs, the
# only scope must be `gmail.readonly`, and the only verbs are GET (Gmail) and POST (sign-in only).
# Verified to fire: adding `https://gmail.googleapis.com/gmail/v1/users/me/messages/send`, a second
# scope, or a "DELETE" literal each fails this.
echo "[check] the Gmail reader can only read..."
mail_rs=crates/fm-serve/src/mail.rs
if [ -f "$mail_rs" ]; then
    stray=$(grep -oE 'https://[a-z0-9.-]*google(apis)?\.com[^" ]*' "$mail_rs" | sort -u | grep -vxE \
        'https://www\.googleapis\.com/auth/gmail\.readonly|https://accounts\.google\.com/o/oauth2/v2/auth|https://oauth2\.googleapis\.com/token|https://oauth2\.googleapis\.com/revoke|https://gmail\.googleapis\.com/gmail/v1/users/me')
    if [ -n "$stray" ]; then
        echo "  FAIL: the Gmail reader names a Google address outside the read-only set:"
        echo "$stray" | sed 's/^/        /'
        fail=1
    fi
    if grep -nE 'auth/(gmail\.(modify|send|compose|insert|labels|metadata|settings)|mail\.google\.com)' "$mail_rs" >/dev/null; then
        echo "  FAIL: the Gmail reader names a scope other than gmail.readonly."
        fail=1
    fi
    if grep -nE '"(PUT|PATCH|DELETE)"' "$mail_rs" >/dev/null; then
        echo "  FAIL: the Gmail reader uses a writing HTTP verb."
        fail=1
    fi
    # Layout-proof: whitespace removed, so a call the formatter split over lines still counts. One
    # `"POST"` literal (inside `post_form`), and every `post_form(` call aims at token or revoke.
    flat=$(tr -d ' \n' < "$mail_rs")
    posts=$(printf '%s' "$flat" | grep -oE '"POST"' | wc -l)
    calls=$(printf '%s' "$flat" | grep -oE '[^n]post_form\(' | wc -l)
    allowed=$(printf '%s' "$flat" | grep -oE 'post_form\((TOKEN_URL|REVOKE_URL)' | wc -l)
    if [ "$posts" -ne 1 ] || [ "$calls" -ne "$allowed" ]; then
        echo "  FAIL: the Gmail reader POSTs somewhere other than Google's sign-in token/revoke endpoints."
        fail=1
    fi
fi

# **Open Food Facts is asked one thing only** (`decisions.md` 2026-10-12, *a barcode may be looked
# up, once, when the person asks*): one product, read, by its barcode. Its terms allow that and
# ask that nothing be scraped or searched as a person types; a second address here — search, a
# write, an image — is a different decision.
echo "[check] Open Food Facts is only ever asked for one product by its barcode..."
off=$(grep -rnoE 'https://[a-z.]*openfoodfacts\.org[^"` )]*' crates mobile/src-tauri/src 2>/dev/null \
    | grep -vE 'https://world\.openfoodfacts\.org/(api/v2/product|product)(/[0-9]+(\?fields=)?)?$' || true)
if [ -n "$off" ]; then
    echo "  FAIL: an Open Food Facts address other than the product read:"
    echo "$off" | sed 's/^/    /'
    fail=1
fi

# **A watch's files are read, never fetched** (`decisions.md` 2026-11-20, *Watch data enters fm as
# files another app wrote*; the coach plan's T10): no Bluetooth, no watch maker's account, no cloud.
# The decoder takes bytes and the import takes a folder; a way to the network in either — a socket,
# an HTTP client, even an address — is a different decision, not a change to make here. (That no
# serial number reaches a note in clear is `crates/fm-app/tests/import_fit.rs`, T10.)
echo "[check] the watch-file reader has no way to the network..."
for f in crates/fm-core/src/fit.rs crates/fm-core/src/fit_write.rs crates/fm-app/src/watch.rs crates/fm-app/src/workout.rs; do
    if [ ! -f "$f" ]; then
        echo "  FAIL: $f is gone — move this check with it."
        fail=1
    elif grep -nE 'std::net|TcpStream|UdpSocket|\bureq\b|\breqwest\b|\bhyper\b|https?://' "$f"; then
        echo "  FAIL: $f names the network above. fm reads watch files another app wrote."
        fail=1
    fi
done

echo "[check] the UI reads the app's clock, never the browser's (one app clock)..."
# `decisions.md#data`, 2026-10-24, *one app clock*: what day or time it is, and which day a moment
# falls on, are asked of `ui/src/lib/appTime.ts`, which holds the zone the server reports; day
# arithmetic is `civil.ts` (UTC, so no zone moves it). The browser's local-time calls answer on the
# browser's zone, which can lag a laptop's change and is another device's on a paired tablet — so
# they are refused everywhere else. A bare `toLocaleString()` is not matched: it also formats numbers.
if grep -rnE '\.(getDate|getHours|getMinutes|getDay|getFullYear|getMonth|setDate|setHours)\(|toLocale(Date|Time)String\(|new Date\([A-Za-z_][A-Za-z0-9_.]*, |toISOString\(\)\.slice\(0, ?10\)|new Date\([^)]*\)\.toLocaleString\(' \
    ui/src --include=*.ts --include=*.svelte \
    | grep -vE '\.test\.ts:|/mock[A-Za-z]*\.ts:|lib/appTime\.ts:|lib/civil\.ts:|lib/zoneLabel\.ts:'; then
    echo "  FAIL: the UI reads the browser's clock above — use appTime.ts (a moment, today, now) or civil.ts (days)."
    fail=1
fi

echo "[check] the phone's APK carries nothing Play Protect called harmful (no boot, alarms, receivers, installing)..."
# known-issues.md, *Play Protect calls the APK harmful*, and decisions.md#track-m, 2026-10-31 (three
# entries): from 0.7.7 every APK drew "Harmful app blocked" until 0.24.5 dropped start-at-boot, the
# exported receivers, wake-up alarms and page-written notifications (0.24.4 had dropped installing
# other apps). Switching a receiver off was not enough — a declaration alone counts. The build adds
# the manifest's permissions (ci/android-inject-service.sh) and the Kotlin (mobile/android/kotlin/,
# copied in by that script since 2026-11-17), so that is where they are refused. A new permission is
# a decisions.md entry first, then a change to the list below.
inject=ci/android-inject-service.sh
kotlin=$(ls mobile/android/kotlin/*.kt)
# FOREGROUND_SERVICE_MEDIA_PLAYBACK: music on in the background, for every build (decisions.md 2026-11-17).
allowed='FOREGROUND_SERVICE|FOREGROUND_SERVICE_DATA_SYNC|FOREGROUND_SERVICE_MEDIA_PLAYBACK|POST_NOTIFICATIONS|RECORD_AUDIO|MODIFY_AUDIO_SETTINGS'
if grep -oE 'uses-permission android:name=\\?"android\.permission\.[A-Z_]+' "$inject" \
    | sed -E 's/.*permission\.//' | grep -vxE "$allowed"; then
    echo "  FAIL: $inject adds the permission(s) above, outside the list Play Protect has passed."
    fail=1
fi
# Comments and the `sed -i …d` lines that strip these from an older generated manifest are allowed.
# shellcheck disable=SC2086 # one word per Kotlin file
if grep -nE 'AlarmManager|BroadcastReceiver|BOOT_COMPLETED|<receiver|ACTION_INSTALL_PACKAGE|PackageInstaller|REQUEST_INSTALL_PACKAGES' "$inject" $kotlin \
    | grep -vE '^([^:]+:)?[0-9]+:[[:space:]]*(#|//|\*)' | grep -v 'sed -i'; then
    echo "  FAIL: $inject brings back a receiver, an alarm, start at boot or installing apps — what drew Play Protect's verdict."
    fail=1
fi

echo "[check] the computer builds link no LGPL encoder (fm-audio is the phone's)..."
# LAME is LGPL and the computer archives are MIT (decisions.md 2026-11-17, structure): only the phone
# app, distributed under GPL-3.0, may depend on fm-audio.
if grep -lE '^fm-audio' crates/*/Cargo.toml | grep -v '^crates/fm-audio/'; then
    echo "  FAIL: a computer crate depends on fm-audio (LAME, LGPL)."
    fail=1
fi

if [ "$fail" -eq 0 ]; then
    echo "all architectural checks passed."
fi
exit "$fail"
