//! Reference, don't ingest: catalog the artifact, never copy it into a note.
//! One function stores the bytes as a content-addressed blob, sniffs the MIME by
//! magic bytes, and extracts *searchable text* — the highest-value feature
//! (search inside every paper). Any step past hashing may fail and only degrades
//! that one feature; the blob is committed regardless.
//!
//! The extracted text is returned to the caller, which puts it in the asset
//! note's **body** (git-tracked). That is deliberate: the heavy binary is a
//! git-ignored blob synced out-of-band, but the lightweight searchable text
//! travels with the notes — so a fresh clone can search a paper's contents
//! before the blob has even synced, and the disposable index rebuilds from the
//! `.md` files alone with no re-extraction.

use crate::blob::{BlobStore, Stored};
use crate::StoreError;
use std::path::{Path, PathBuf};
use std::process::Command;

pub struct Ingested {
    pub hash: String,
    pub deduped: bool,
    pub mime: String,
    pub filename: String,
    /// Extracted searchable text (PDF via pdftotext, or the file itself when it
    /// is text). `None` for binary media with no text to extract.
    pub text: Option<String>,
    /// An audio file's own tags (`audio.rs`), and the hash of its cover once stored as a blob of
    /// its own. `None` for anything that is not audio, or audio `lofty` could not read.
    pub audio: Option<Audio>,
}

/// What an audio file said about itself, with its cover already in the blob store.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Audio {
    pub tags: crate::audio::AudioTags,
    /// `sha256` hex of the embedded cover, stored as its own blob. The bytes are dropped from
    /// `tags.cover` once stored, so an `Ingested` never carries a picture around.
    pub cover: Option<String>,
}

/// Read an audio blob's tags and store its cover. Best-effort like every step past hashing: a
/// cover that will not store loses the cover, never the song.
fn audio_of(store: &BlobStore, blob: &Path, mime: Option<&str>) -> Option<Audio> {
    if !mime.is_some_and(|m| m.starts_with("audio/")) {
        return None;
    }
    let mut tags = crate::audio::read_tags(blob)?;
    let cover =
        tags.cover.take().and_then(|(bytes, _)| store.put_bytes(&bytes).ok()).map(|s| s.hash);
    Some(Audio { tags, cover })
}

/// Store `src` in the vault's blob store and extract what is searchable.
pub fn ingest_file(vault: &Path, src: &Path) -> Result<Ingested, StoreError> {
    let name = src.file_name().and_then(|n| n.to_str()).unwrap_or("asset").to_string();
    ingest_file_named(vault, src, &name)
}

/// [`ingest_file`], with the filename given rather than read off the path.
///
/// **For the chunked upload path**, where the bytes land in a session file called `part` and the
/// name the user chose arrived separately — see [`chunked`]. Splitting the name out is the whole
/// difference between the two entry points; everything below is shared, and deliberately so:
/// a second copy of the sniff-and-extract logic is how the two paths would drift on SVG or on
/// text extraction, and only one of them would be tested.
pub fn ingest_file_named(vault: &Path, src: &Path, filename: &str) -> Result<Ingested, StoreError> {
    let store = BlobStore::new(vault);
    let Stored { hash, deduped } = store.put_file(src)?;
    describe(&store, src, hash, deduped, filename)
}

/// MIME and searchable text for a blob just stored from `src`.
fn describe(
    store: &BlobStore,
    src: &Path,
    hash: String,
    deduped: bool,
    filename: &str,
) -> Result<Ingested, StoreError> {
    let blob = store.path_for(&hash);

    // Sniff by content, never the extension. SVG (which infer misreads/misses)
    // wins over the magic-byte guess; otherwise fall back to infer. **Only the head is read**:
    // `sniff_svg` looks at the first KiB, and reading the whole file to get it put a 500 MB
    // recording into memory just to say it was not an SVG.
    let sniffed = read_head(src, 1024)
        .and_then(|b| sniff_svg(&b).map(str::to_string))
        .or_else(|| infer::get_from_path(src).ok().flatten().map(|t| t.mime_type().to_string()));
    let text = extract_text(&blob, sniffed.as_deref());
    let audio = audio_of(store, &blob, sniffed.as_deref());
    let mime = sniffed.unwrap_or_else(|| {
        // No known signature: call it text if it parsed as UTF-8, else opaque.
        if text.is_some() {
            "text/plain".into()
        } else {
            "application/octet-stream".into()
        }
    });
    Ok(Ingested { hash, deduped, mime, filename: filename.to_string(), text, audio })
}

/// Store `bytes` in the vault's blob store and extract what is searchable — the
/// browser-upload twin of [`ingest_file`]. MIME is sniffed from the bytes (magic
/// bytes, never the extension); text is extracted from the *stored* blob path so
/// `pdftotext` still runs on a real file.
pub fn ingest_bytes(vault: &Path, filename: &str, bytes: &[u8]) -> Result<Ingested, StoreError> {
    let store = BlobStore::new(vault);
    let Stored { hash, deduped } = store.put_bytes(bytes)?;
    let blob = store.path_for(&hash);

    // SVG first: infer reports prologue SVGs as text/xml and prologue-less ones as
    // None — but both must be image/svg+xml for an <img> to draw them.
    let sniffed = sniff_svg(bytes)
        .map(str::to_string)
        .or_else(|| infer::get(bytes).map(|t| t.mime_type().to_string()));
    let text = extract_text(&blob, sniffed.as_deref());
    let audio = audio_of(&store, &blob, sniffed.as_deref());
    let mime = sniffed.unwrap_or_else(|| {
        if text.is_some() {
            "text/plain".into()
        } else {
            "application/octet-stream".into()
        }
    });
    Ok(Ingested { hash, deduped, mime, filename: filename.to_string(), text, audio })
}

/// `infer` is magic-byte only, so it misses SVG — a prologue-less SVG signatures
/// as nothing, and an `<?xml>`-prologue one signatures as `text/xml`. Either way
/// an SVG *must* be served as `image/svg+xml` or an `<img>` refuses to draw it,
/// so this head-check for an `<svg` root takes precedence over infer. Only SVG is
/// special-cased; other signature-less formats stay `None` (link/plain text).
fn sniff_svg(bytes: &[u8]) -> Option<&'static str> {
    let head = &bytes[..bytes.len().min(1024)];
    let text = String::from_utf8_lossy(head).to_ascii_lowercase();
    // **An HTML page is not an SVG because it draws one** (2026-11-29): a saved page with an inline
    // `<svg>` near its top (a logo, an icon) was served as `image/svg+xml`, and so downloaded
    // instead of opening as its copy. A document that says it is HTML is HTML.
    let start = text.trim_start_matches(['\u{feff}', ' ', '\t', '\r', '\n']);
    if start.starts_with("<!doctype html") || start.starts_with("<html") {
        return None;
    }
    text.contains("<svg").then_some("image/svg+xml")
}

/// The first `n` bytes of a file, or fewer if it is shorter.
fn read_head(path: &Path, n: usize) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut buf = Vec::with_capacity(n);
    std::fs::File::open(path).ok()?.take(n as u64).read_to_end(&mut buf).ok()?;
    Some(buf)
}

/// The largest file read whole as text. Past this a "text" file is a log or a dataset, not
/// something a note should carry as its body — and an unrecognised binary (a ROS bag has no
/// signature `infer` knows) was read whole only to fail as UTF-8.
const MAX_TEXT_BYTES: u64 = 8 * 1024 * 1024;

fn extract_text(blob: &Path, mime: Option<&str>) -> Option<String> {
    let small = || blob.metadata().map(|m| m.len() <= MAX_TEXT_BYTES).unwrap_or(false);
    let text = match mime {
        Some("application/pdf") => pdftotext(blob)?,
        // Text, or no known magic signature (maybe plain text): read iff valid UTF-8 and not huge.
        Some(m) if m.starts_with("text/") && small() => std::fs::read_to_string(blob).ok()?,
        None if small() => std::fs::read_to_string(blob).ok()?,
        // A known binary (image, audio, video, …) has no extractable text.
        _ => return None,
    };
    let text = text.trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

/// Can this machine read the text out of a PDF?
///
/// **Declared, because until now this feature failed in total silence.** `pdftotext` had no
/// capability check and no user-facing string anywhere: a PDF ingested with an empty body, search
/// never found it, and nothing said why — you discover it on the day you go looking for a paper you
/// know you filed. Every other external tool here declares itself (`git::available`,
/// `backup::available`); this one was simply missed.
///
/// Cached like the others: poppler does not appear halfway through a run, and this is asked on the
/// heartbeat.
pub fn pdf_text_available() -> bool {
    static AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        Command::new("pdftotext")
            .arg("-v")
            .output()
            // `pdftotext -v` prints its version to stderr and exits non-zero on some builds, so the
            // question is whether it RAN, not what it returned.
            .is_ok()
    })
}

/// poppler's `pdftotext`; `-` writes plain text to stdout. Invoked as a
/// subprocess, never linked — poppler is GPL and must stay out of our binary.
fn pdftotext(blob: &Path) -> Option<String> {
    let out = Command::new("pdftotext").arg("-q").arg(blob).arg("-").output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).to_string())
}

/// The derived-thumbnail path for a blob, `vault/derived/<hash>/thumb.webp`.
/// [`thumbnail`] writes it best-effort; the gallery and read view read it back to
/// show a preview (falling back to the AssetMissing placeholder when it is
/// absent). One place owns this layout so writer and reader can never disagree.
pub fn thumb_path(vault: &Path, hash: &str) -> PathBuf {
    vault.join("derived").join(hash).join("thumb.webp")
}

/// Sniff a stored blob's MIME by magic bytes (never the extension) — what the
/// read view uses to pick an inline element (image / PDF / video / audio).
/// `infer` reads only the first ~8 KiB, so this is O(1) on any blob size. Falls
/// back to an SVG head-check (`infer` can't see XML text); still `None` for other
/// signature-less formats (plain text, CSV…), which render as a link.
pub fn sniff_mime(path: &Path) -> Option<String> {
    // Read the head once; an SVG (infer misreads it as text/xml, or misses it) must
    // win over the magic-byte guess so the read view serves image/svg+xml.
    let mut head = [0u8; 1024];
    let n = std::fs::File::open(path)
        .and_then(|mut f| std::io::Read::read(&mut f, &mut head))
        .unwrap_or(0);
    if let Some(svg) = sniff_svg(&head[..n]) {
        return Some(svg.to_string());
    }
    infer::get_from_path(path).ok().flatten().map(|t| t.mime_type().to_string())
}

/// Best-effort thumbnail via libvips (subprocess). Writes
/// `vault/derived/<hash>/thumb.webp`. Failure is not fatal — the gallery falls
/// back to the AssetMissing placeholder. Returns the thumbnail path on success.
pub fn thumbnail(vault: &Path, hash: &str) -> Result<PathBuf, StoreError> {
    // **Already there? Then it is already right.** A thumbnail is a pure function of a
    // content-addressed blob, so re-running vipsthumbnail over one is work whose only possible
    // result is the bytes already on disk. This matters beyond dedup: `dispatch`'s ingest arms now
    // generate the thumbnail *outside* the vault lock and then call `asset_note`, which calls this
    // again — the short-circuit is what keeps that second call free instead of a second subprocess.
    let existing = thumb_path(vault, hash);
    if existing.is_file() {
        return Ok(existing);
    }
    let blob = BlobStore::new(vault).path_for(hash);
    let dir = thumb_path(vault, hash).parent().expect("thumb path has a parent").to_path_buf();
    std::fs::create_dir_all(&dir).map_err(io)?;
    // vipsthumbnail resolves a *relative* `-o` against the INPUT file's
    // directory, which mangles the path when the vault is relative (the default).
    // Canonicalize to an absolute output path so it lands in derived/ regardless.
    let thumb = std::fs::canonicalize(&dir).map_err(io)?.join("thumb.webp");
    // `.output()` (not `.status()`) so vipsthumbnail's stderr never spams the CLI
    // — thumbnailing is best-effort and its failure only degrades a gallery tile.
    let out = Command::new("vipsthumbnail")
        .arg(&blob)
        .arg("--size")
        .arg("400x400")
        .arg("-o")
        .arg(format!("{}[Q=80]", thumb.display()))
        .output()
        .map_err(|e| StoreError::Io(format!("vipsthumbnail: {e}")))?;
    if !out.status.success() {
        return Err(StoreError::Io(format!(
            "vipsthumbnail failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(thumb)
}

fn io(e: std::io::Error) -> StoreError {
    StoreError::Io(e.to_string())
}
