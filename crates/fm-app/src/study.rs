//! **Highlights and reviews** (`decisions.md` 2026-11-29): reading, writing from what was read, and
//! coming back to it.
//!
//! - A highlight is `==words==` in a note's own text (a PDF's are list lines in its paper note,
//!   ending in a link to the page). [`highlights`] lists them for the editor's `((`, scanning bodies
//!   the way `backlinks` does — only when `((` is typed, never indexed.
//! - [`highlight_pdf`] keeps a PDF's highlight as a line in the PDF's note (made if there is none):
//!   `- ==words== — [p. 4](asset:sha256-…#page=4&search=…&phrase=true)`. The page comes from the text
//!   `pdftotext` extracted at ingest, which keeps a form feed between pages ([`page_of`]).
//! - A note under review carries `review` (a day) and `review_gap` (days, as text); [`reviews`] lists
//!   those due. It is not `due`: only a task is overdue.
//!
//! [`highlight_spans`] must agree with the UI's `spans` (`ui/src/lib/highlight.ts`) on what counts as
//! a highlight: both read `ui/src/lib/highlight.fixtures.json` in their tests.

use crate::dto::ObjectMeta;
use fm_core::{Store, StoreError};
use fm_model::Kind;
use fm_model::{Id, Object};
use fm_query::{Filter, Predicate, Query, SortKey};
use serde::Serialize;

/// One highlight, in the words it reads as.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Span {
    pub text: String,
    /// The asset link on the same line (`asset:sha256-…#page=4&search=…`): a PDF's place.
    pub place: Option<String>,
}

/// A highlight as `((` lists it: the words, where they are, and what to call that place.
#[derive(Debug, Clone, Serialize)]
pub struct Highlight {
    pub note: String,
    pub title: String,
    pub kind: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub place: Option<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub authors: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub year: String,
}

/// Byte ranges where Markdown means nothing: fenced code blocks and inline code.
fn code_ranges(src: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut offset = 0;
    let mut fence: Option<(char, usize, usize)> = None; // (mark char, run length, start)
    for line in src.split('\n') {
        let trimmed = line.trim_start();
        let run = |c: char| trimmed.chars().take_while(|&x| x == c).count();
        let opener = ['`', '~'].into_iter().map(|c| (c, run(c))).find(|&(_, n)| n >= 3);
        match (fence, opener) {
            (Some((c, n, from)), Some((c2, n2))) if c == c2 && n2 >= n => {
                out.push((from, offset + line.len()));
                fence = None;
            }
            (Some(_), _) => {}
            (None, Some((c, n))) => fence = Some((c, n, offset)),
            (None, None) => {
                // Inline code: a run of backticks closed by a run of the same length.
                let b = line.as_bytes();
                let mut i = 0;
                while i < b.len() {
                    if b[i] != b'`' {
                        i += 1;
                        continue;
                    }
                    let n = b[i..].iter().take_while(|&&x| x == b'`').count();
                    let mut j = i + n;
                    let mut closed = None;
                    while j < b.len() {
                        if b[j] == b'`' {
                            let m = b[j..].iter().take_while(|&&x| x == b'`').count();
                            if m == n && j > i + n {
                                closed = Some(j + m);
                                break;
                            }
                            j += m;
                        } else {
                            j += 1;
                        }
                    }
                    match closed {
                        Some(end) => {
                            out.push((offset + i, offset + end));
                            i = end;
                        }
                        None => i += n,
                    }
                }
            }
        }
        offset += line.len() + 1;
    }
    if let Some((_, _, from)) = fence {
        out.push((from, src.len()));
    }
    out
}

/// Is there a blank line (a newline, only whitespace, another newline) in `s`?
fn crosses_blank_line(s: &str) -> bool {
    let mut after_newline = false;
    for c in s.chars() {
        if c == '\n' {
            if after_newline {
                return true;
            }
            after_newline = true;
        } else if !c.is_whitespace() {
            after_newline = false;
        }
    }
    false
}

/// Every highlight in document order, outside code: `==` then a non-space, up to the first `==`
/// after a non-space that is not followed by a third `=`, within one paragraph.
pub fn highlight_spans(body: &str) -> Vec<Span> {
    mark_ranges(body)
        .into_iter()
        .map(|(from, to)| {
            let line_end = body[to..].find('\n').map_or(body.len(), |k| to + k);
            let place = asset_link(&body[to..line_end]);
            Span { text: plain(&body[from + 2..to - 2]), place }
        })
        .collect()
}

/// The byte ranges of every highlight, its marks included (see [`highlight_spans`]).
fn mark_ranges(body: &str) -> Vec<(usize, usize)> {
    let code = code_ranges(body);
    let inside = |at: usize| code.iter().any(|&(a, b)| at >= a && at < b);
    let b = body.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i + 1 < b.len() {
        if !(b[i] == b'=' && b[i + 1] == b'=') {
            i += 1;
            continue;
        }
        let open = i;
        let start = i + 2;
        let first = body[start..].chars().next();
        if first.is_none_or(char::is_whitespace) {
            i += 1;
            continue;
        }
        // The first closing `==` that ends the highlight.
        let mut j = start + first.map_or(1, char::len_utf8);
        let mut close = None;
        while j + 1 < b.len() {
            if b[j] == b'=' && b[j + 1] == b'=' {
                let before = body[..j].chars().next_back();
                let third = b.get(j + 2) == Some(&b'=');
                if before.is_some_and(|c| !c.is_whitespace()) && !third {
                    close = Some(j);
                    break;
                }
            }
            j += 1;
        }
        let Some(end) = close else {
            i += 1;
            continue;
        };
        let inner = &body[start..end];
        if crosses_blank_line(inner) {
            i += 1;
            continue;
        }
        if inside(open) {
            i = open + 2;
            continue;
        }
        let to = end + 2;
        out.push((open, to));
        i = to;
    }
    out
}

/// The first `](asset:…)` destination in `s`.
fn asset_link(s: &str) -> Option<String> {
    let at = s.find("](asset:")?;
    let rest = &s[at + 2..];
    let end = rest.find(|c: char| c == ')' || c.is_whitespace())?;
    Some(rest[..end].to_string())
}

/// A highlight's words as they read: links to their text, emphasis and code marks gone, spaces
/// collapsed. (The UI's `plain` does the same for what it shows.)
pub fn plain(md: &str) -> String {
    // Links and images: `[text](dest)` → `text`; colour tokens: `[text]{.token}` → `text`.
    let mut s = String::with_capacity(md.len());
    let mut rest = md;
    while let Some(open) = rest.find('[') {
        let (head, tail) = rest.split_at(open);
        s.push_str(head.strip_suffix('!').unwrap_or(head));
        let Some(close) = tail.find(']') else {
            s.push_str(tail);
            rest = "";
            break;
        };
        let text = &tail[1..close];
        let after = &tail[close + 1..];
        let skip = if after.starts_with('(') {
            after.find(')').map(|k| k + 1)
        } else if after.starts_with("{.") {
            after.find('}').map(|k| k + 1)
        } else {
            None
        };
        match skip {
            Some(k) if !text.contains('\n') => {
                s.push_str(text);
                rest = &after[k..];
            }
            _ => {
                if head.ends_with('!') {
                    s.push('!');
                }
                s.push('[');
                rest = &tail[1..];
            }
        }
    }
    s.push_str(rest);
    let s = s.replace("**", "").replace("__", "").replace("~~", "").replace(['`', '*'], "");
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

const LIMIT_MAX: usize = 500;

/// The highlights `((` offers: those in the `near` notes first (the document open beside the note
/// being written), then everyone else's, most recently changed note first. At most `limit`.
pub fn highlights(
    store: &dyn Store,
    near: &[String],
    limit: usize,
) -> Result<Vec<Highlight>, StoreError> {
    let q = Query {
        filter: crate::thread::notes_base(),
        sort: vec![SortKey::desc("updated")],
        ..Default::default()
    };
    let rows = store.query(&q)?.rows;
    let near: Vec<Id> = near.iter().filter_map(|s| s.parse().ok()).collect();
    let rank = |o: &Object| near.iter().position(|n| *n == o.id).unwrap_or(usize::MAX);
    let mut ordered: Vec<&Object> = rows.iter().filter(|o| o.body.contains("==")).collect();
    ordered.sort_by_key(|o| rank(o)); // stable: within a rank, most recently changed first
    let limit = limit.clamp(1, LIMIT_MAX);
    let mut out = Vec::new();
    for o in ordered {
        let meta = ObjectMeta::from(o);
        let prop = |k: &str| meta.props.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
        for s in highlight_spans(&o.body) {
            out.push(Highlight {
                note: meta.id.clone(),
                title: meta.title.clone().unwrap_or_else(|| "Untitled".into()),
                kind: meta.kind_key.clone(),
                text: s.text,
                place: s.place,
                authors: prop("authors"),
                year: prop("year"),
            });
            if out.len() >= limit {
                return Ok(out);
            }
        }
    }
    Ok(out)
}

// ---- A page's highlight, marked in the note that keeps the page ----------------------------------
//
// The read view finds a selection's place by counting (`highlight.ts: sourceRange`); a selection
// made on the web page has no such count in its copy, so the words just before it on the page tell
// repeated words apart instead. The same rules as `highlight.ts: pickRange` and `wrap`, kept in step
// by `highlight.fixtures.json`'s `pageWraps`; where the UI also checks by rendering, this checks that
// only marks changed and that there is one more highlight.

/// The words of a text (letters and digits), with their byte ranges.
fn word_runs(s: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut start = None;
    for (i, c) in s.char_indices() {
        match (c.is_alphanumeric(), start) {
            (true, None) => start = Some(i),
            (false, Some(a)) => {
                out.push((a, i));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(a) = start {
        out.push((a, s.len()));
    }
    out
}

/// Link and image destinations, `](…)`: words in an address are not words on screen.
fn destinations(src: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(k) = src[from..].find("](") {
        let open = from + k;
        let rest = &src[open + 2..];
        match rest.find([')', '\n']) {
            Some(e) if rest.as_bytes()[e] == b')' => {
                out.push((open, open + 2 + e + 1));
                from = open + 2 + e + 1;
            }
            _ => from = open + 2,
        }
    }
    out
}

/// Inline constructs a highlight must not cut in two: links and images, colour tokens, inline code,
/// emphasis, strike-through, and existing highlights (which a new one takes in whole).
fn constructs(src: &str) -> Vec<(usize, usize)> {
    let mut out: Vec<(usize, usize)> = Vec::new();
    // Links, images, colour tokens: `[` … `](…)` or `]{.x}` on one line.
    for (open, end) in destinations(src) {
        let line_start = src[..open].rfind('\n').map_or(0, |k| k + 1);
        if let Some(b) = src[line_start..open].rfind('[') {
            let b = line_start + b;
            let b = if b > 0 && src.as_bytes()[b - 1] == b'!' { b - 1 } else { b };
            out.push((b, end));
        }
    }
    let mut from = 0;
    while let Some(k) = src[from..].find("]{.") {
        let at = from + k;
        let line_start = src[..at].rfind('\n').map_or(0, |k| k + 1);
        if let (Some(b), Some(e)) = (src[line_start..at].rfind('['), src[at..].find('}')) {
            out.push((line_start + b, at + e + 1));
        }
        from = at + 3;
    }
    out.extend(code_ranges(src));
    out.extend(mark_ranges(src));
    // Paired delimiters on one line, longest first so `**` is not read as two `*`.
    let mut line_start = 0;
    for line in src.split('\n') {
        let mut used = vec![false; line.len()];
        for delim in ["**", "__", "~~", "*", "_"] {
            let mut open: Option<usize> = None;
            let mut i = 0;
            while i + delim.len() <= line.len() {
                let here = line.is_char_boundary(i)
                    && line[i..].starts_with(delim)
                    && !used[i..i + delim.len()].iter().any(|&u| u);
                // A single `_` inside a word (snake_case) is not emphasis. Only asked at a char
                // boundary (`here`): slicing elsewhere would cut a character in two.
                let in_word = here
                    && delim == "_"
                    && i > 0
                    && line[..i].chars().next_back().is_some_and(char::is_alphanumeric)
                    && line[i + 1..].chars().next().is_some_and(char::is_alphanumeric);
                if here && !in_word {
                    match open {
                        None => open = Some(i),
                        Some(a) => {
                            out.push((line_start + a, line_start + i + delim.len()));
                            used[a..a + delim.len()].iter_mut().for_each(|u| *u = true);
                            used[i..i + delim.len()].iter_mut().for_each(|u| *u = true);
                            open = None;
                        }
                    }
                    i += delim.len();
                } else {
                    i += 1;
                }
            }
        }
        line_start += line.len() + 1;
    }
    out
}

/// Widen `(from, to)` until neither end cuts a construct in two, and it takes in any highlight it
/// touches.
fn snap(src: &str, mut from: usize, mut to: usize) -> (usize, usize) {
    let cs = constructs(src);
    let marks = mark_ranges(src);
    loop {
        let (f, t) = (from, to);
        for &(a, b) in &cs {
            if a < from && from < b {
                from = a;
            }
            if a < to && to < b {
                to = b;
            }
        }
        for &(a, b) in &marks {
            if a <= to && b >= from {
                from = from.min(a);
                to = to.max(b);
            }
        }
        if (f, t) == (from, to) {
            return (from, to);
        }
    }
}

/// The length of a line's block prefix, which stays outside the marks: indent, `>`, a list marker,
/// a task box, a heading's `#`.
fn prefix_len(line: &str) -> usize {
    let b = line.as_bytes();
    let mut i = 0;
    let ws = |i: &mut usize| {
        while *i < b.len() && (b[*i] == b' ' || b[*i] == b'\t') {
            *i += 1;
        }
    };
    ws(&mut i);
    while i < b.len() && b[i] == b'>' {
        i += 1;
        ws(&mut i);
    }
    let rest = &line[i..];
    if (rest.starts_with("- ") || rest.starts_with("* ") || rest.starts_with("+ "))
        && rest.len() > 1
    {
        i += 2;
        ws(&mut i);
        for task in ["[ ] ", "[x] ", "[X] "] {
            if line[i..].starts_with(task) {
                i += task.len();
                ws(&mut i);
            }
        }
    } else if let Some(d) = rest.find(|c: char| !c.is_ascii_digit()).filter(|&d| d > 0) {
        if rest[d..].starts_with(". ") || rest[d..].starts_with(") ") {
            i += d + 2;
            ws(&mut i);
        }
    } else if rest.starts_with('#') {
        let h = rest.chars().take_while(|&c| c == '#').count();
        if h <= 6 && rest[h..].starts_with(' ') {
            i += h + 1;
        }
    }
    i
}

/// `body` with `==…==` round `text` — the occurrence whose preceding words best match `before` —
/// one pair per line, merged with any highlight it touches. `None` when the words are not there
/// (outside code and addresses), or the result would be more than one more highlight's marks.
pub fn wrap_words(body: &str, text: &str, before: &str) -> Option<String> {
    let want: Vec<&str> = word_runs(text).into_iter().map(|(a, b)| &text[a..b]).collect();
    if want.is_empty() {
        return None;
    }
    let code = code_ranges(body);
    let dest = destinations(body);
    let hidden = |at: usize| code.iter().chain(&dest).any(|&(a, b)| at >= a && at < b);
    let toks: Vec<(usize, usize)> =
        word_runs(body).into_iter().filter(|&(a, _)| !hidden(a)).collect();
    let w = |k: usize| &body[toks[k].0..toks[k].1];
    let n = want.len();
    let fits = |i: usize| -> bool {
        if n == 1 {
            return w(i).contains(want[0]);
        }
        w(i).ends_with(want[0])
            && w(i + n - 1).starts_with(want[n - 1])
            && (1..n - 1).all(|k| w(i + k) == want[k])
    };
    let hits: Vec<usize> = (0..toks.len().saturating_sub(n - 1)).filter(|&i| fits(i)).collect();
    let lead: Vec<&str> =
        word_runs(before).into_iter().rev().take(8).map(|(a, b)| &before[a..b]).collect();
    let score =
        |i: usize| (0..lead.len()).take_while(|&k| k < i && w(i - 1 - k) == lead[k]).count();
    let best = *hits.iter().max_by(|&&a, &&b| score(a).cmp(&score(b)).then(b.cmp(&a)))?;
    let (from, to) = snap(body, toks[best].0, toks[best + n - 1].1);
    // Inside a fenced code block: nothing to mark.
    let fenced = code
        .iter()
        .any(|&(a, b)| body[a..b].trim_start().starts_with("```") && from >= a && from < b);
    if fenced {
        return None;
    }
    let merged = mark_ranges(body).iter().filter(|&&(a, b)| a >= from && b <= to).count();
    let mut inner = body[from..to].to_string();
    for (a, b) in mark_ranges(&inner).into_iter().rev() {
        inner.replace_range(b - 2..b, "");
        inner.replace_range(a..a + 2, "");
    }
    let at_line_start = from == 0 || body.as_bytes()[from - 1] == b'\n';
    let lines: Vec<String> = inner
        .split('\n')
        .enumerate()
        .map(|(k, line)| {
            let pre = if k == 0 && !at_line_start { 0 } else { prefix_len(line) };
            let (head, rest) = line.split_at(pre);
            let lead = rest.len() - rest.trim_start().len();
            let words = rest.trim();
            if words.is_empty() {
                return line.to_string();
            }
            let trail = &rest[lead + words.len()..];
            format!("{head}{}=={words}=={trail}", &rest[..lead])
        })
        .collect();
    let next = format!("{}{}{}", &body[..from], lines.join("\n"), &body[to..]);
    // Only marks changed, and there is at least one more highlight than before (less those merged).
    let bare = |s: &str| s.replace("==", "");
    let more = mark_ranges(&next).len() + merged > mark_ranges(body).len();
    (bare(&next) == bare(body) && more).then_some(next)
}

/// What `highlight_page` did.
#[derive(Debug, Clone, Serialize)]
pub struct PageHighlight {
    /// The note marked; `None` when no note keeping the page holds the words (the add-on keeps the
    /// page, then asks again).
    pub note: Option<String>,
    pub title: String,
}

/// **Highlight on a web page** (`decisions.md` 2026-11-29): `text`, selected on the page at `url`,
/// marked in the note that keeps the page (one whose `source_url` is that page and whose text holds
/// the words), the most recently changed first.
pub fn highlight_page(
    store: &mut dyn Store,
    url: &str,
    text: &str,
    before: &str,
) -> Result<PageHighlight, StoreError> {
    let Some(key) = crate::source::page_key(url) else {
        return Err(StoreError::Parse("only a web page's address".into()));
    };
    let q = Query {
        filter: crate::thread::notes_base(),
        sort: vec![SortKey::desc("updated")],
        ..Default::default()
    };
    for mut o in store.query(&q)?.rows {
        let keeps = o.extra.get("source_url").is_some_and(|v| {
            crate::source::page_key(&v.display()).as_deref() == Some(key.as_str())
        });
        if !keeps {
            continue;
        }
        if let Some(next) = wrap_words(&o.body, text, before) {
            o.body = next;
            o.updated = time::OffsetDateTime::now_utc();
            store.put(&o)?;
            let meta = ObjectMeta::from(&o);
            return Ok(PageHighlight {
                note: Some(meta.id),
                title: meta.title.unwrap_or_else(|| "the page".into()),
            });
        }
    }
    Ok(PageHighlight { note: None, title: String::new() })
}

/// **Undo a highlight made from the browser**: in note `id`, the last highlight reading `text` loses
/// its marks, or the last line equal to `line` (a PDF's) goes. Refused when neither is there.
pub fn highlight_undo(
    store: &mut dyn Store,
    id: &str,
    text: &str,
    line: &str,
) -> Result<(), StoreError> {
    let parsed: Id = id.parse().map_err(|_| StoreError::Parse(format!("invalid id: {id}")))?;
    let mut o = store.get(parsed)?.ok_or(StoreError::NotFound(parsed))?;
    let next = if !line.is_empty() {
        let full = format!("{line}\n");
        o.body.rfind(&full).map(|at| format!("{}{}", &o.body[..at], &o.body[at + full.len()..]))
    } else {
        let want = text.split_whitespace().collect::<Vec<_>>().join(" ");
        mark_ranges(&o.body)
            .into_iter()
            .rev()
            .find(|&(a, b)| plain(&o.body[a + 2..b - 2]) == want)
            .map(|(a, b)| format!("{}{}{}", &o.body[..a], &o.body[a + 2..b - 2], &o.body[b..]))
    };
    let Some(next) = next else {
        return Err(StoreError::Parse("that highlight is no longer in the note".into()));
    };
    o.body = next;
    o.updated = time::OffsetDateTime::now_utc();
    store.put(&o)
}

/// Collapse whitespace and join words broken by a hyphen at a line end (`trans-\nformer`).
fn normalise(s: &str) -> String {
    let joined = s.replace("-\n", "");
    joined.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// The page (1-based) of `text` in a PDF's extracted text, where pages are separated by form feeds
/// (`\u{c}`, as `pdftotext` writes them). `None` when the words are not there (or it has no text).
pub fn page_of(extracted: &str, text: &str) -> Option<usize> {
    let want = normalise(text);
    if want.is_empty() {
        return None;
    }
    let pages: Vec<String> = extracted.split('\u{c}').map(normalise).collect();
    if let Some(n) = pages.iter().position(|p| p.contains(&want)) {
        return Some(n + 1);
    }
    // A passage that runs over a page break: the page it starts on.
    let mut all = String::new();
    let mut starts = Vec::new();
    for p in &pages {
        starts.push(all.len());
        all.push_str(p);
        all.push(' ');
    }
    let at = all.find(&want)?;
    Some(starts.iter().rposition(|&s| s <= at)? + 1)
}

/// The 64 hex digits of a blob reference however it is written (`asset:sha256-…`, `sha256:…`,
/// percent-encoded in an address), lower-cased.
pub fn hash_of(reference: &str) -> Option<String> {
    let r = reference.replace("%3A", ":").replace("%3a", ":").to_ascii_lowercase();
    let at = r.find("sha256").map(|i| i + "sha256".len() + 1)?;
    let hex: String = r.get(at..)?.chars().take_while(char::is_ascii_hexdigit).collect();
    (hex.len() == 64).then_some(hex)
}

/// Percent-encode for a URL fragment's value (unreserved characters kept).
fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The line a PDF's highlight is kept as.
pub fn pdf_line(hex: &str, text: &str, page: Option<usize>) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    let shown = words.join(" ").replace("==", "=");
    // pdf.js's find looks for the start of the passage: a few words find it, a long one may not.
    let search = enc(&words.iter().take(6).copied().collect::<Vec<_>>().join(" "));
    match page {
        Some(n) => format!(
            "- =={shown}== — [p. {n}](asset:sha256-{hex}#page={n}&search={search}&phrase=true)"
        ),
        None => {
            format!("- =={shown}== — [the PDF](asset:sha256-{hex}#search={search}&phrase=true)")
        }
    }
}

/// The asset note of a blob: its file name and extracted text.
fn asset_note(store: &dyn Store, hex: &str) -> Result<Option<Object>, StoreError> {
    let want = format!("sha256:{hex}");
    let q = Query {
        filter: Filter::new().and(Predicate::Kind(vec![Kind::Asset])),
        ..Default::default()
    };
    Ok(store.query(&q)?.rows.into_iter().find(|o| o.assets.contains(&want)))
}

/// The vault a blob's asset note is in (`""`: the default), where a new note about it goes.
pub fn asset_vault(store: &dyn Store, reference: &str) -> Result<String, StoreError> {
    let hex = hash_of(reference)
        .ok_or_else(|| StoreError::Parse(format!("not a blob reference: {reference}")))?;
    Ok(asset_note(store, &hex)?.map(|o| ObjectMeta::from(&o).vault).unwrap_or_default())
}

/// The note a PDF's highlights go into: a `paper` note pointing at it first, else any note
/// pointing at it (by `assets` or a link in its text), most recently changed first.
fn note_about(store: &dyn Store, hex: &str) -> Result<Option<Object>, StoreError> {
    let q = Query {
        filter: crate::thread::notes_base(),
        sort: vec![SortKey::desc("updated")],
        ..Default::default()
    };
    let want = format!("sha256:{hex}");
    let link = format!("sha256-{hex}");
    let rows = store.query(&q)?.rows;
    let about =
        |o: &&Object| o.assets.contains(&want) || o.body.contains(&link) || o.body.contains(&want);
    let pointing: Vec<&Object> = rows.iter().filter(about).collect();
    let paper = pointing.iter().find(|o| o.tags.iter().any(|t| t == "paper"));
    Ok(paper.or(pointing.first()).map(|o| (*o).clone()))
}

/// What `highlight_pdf` did.
#[derive(Debug, Clone, Serialize)]
pub struct PdfHighlight {
    pub note: String,
    pub title: String,
    pub page: Option<usize>,
    pub line: String,
    /// The note was made for this highlight.
    pub made: bool,
    /// A saved page's copy: the words were marked in the note keeping the page (no line).
    pub marked: bool,
}

/// **Highlight in a PDF** (`decisions.md` 2026-11-29): `text`, selected in the PDF `reference`
/// names, kept as a line in the PDF's note, with the page it is on. When no note points at the PDF,
/// one is made in `vault`: *Highlights: <file name>*, tagged `paper`, linking the PDF.
///
/// **A saved page's copy** opens from the same address as a PDF (`/api/blob/…`). Highlighting in it
/// marks the words in the note that keeps the page (the one linking the copy), as a highlight on
/// the live page does (`marked: true`, no line).
pub fn highlight_pdf(
    store: &mut dyn Store,
    vault: &str,
    reference: &str,
    text: &str,
    before: &str,
) -> Result<PdfHighlight, StoreError> {
    let hex = hash_of(reference)
        .ok_or_else(|| StoreError::Parse(format!("not a blob reference: {reference}")))?;
    if text.split_whitespace().next().is_none() {
        return Err(StoreError::Parse("nothing selected to highlight".into()));
    }
    let asset = asset_note(store, &hex)?;
    let mime =
        asset.as_ref().and_then(|a| a.extra.get("mime")).map(|v| v.display()).unwrap_or_default();
    // Anything but a PDF that a selection can be made in is a saved page's copy (copies saved before
    // 2026-11-29 may be recorded as `image/svg+xml`: `fm_core::ingest::sniff_svg`).
    if !mime.is_empty() && mime != "application/pdf" {
        let mut o = note_about(store, &hex)?.ok_or_else(|| {
            StoreError::Parse("no note keeps this page's copy; save the page first".into())
        })?;
        let next = wrap_words(&o.body, text, before).ok_or_else(|| {
            StoreError::Parse(
                "the words are not in the note keeping this page; mark them there".into(),
            )
        })?;
        o.body = next;
        o.updated = time::OffsetDateTime::now_utc();
        store.put(&o)?;
        let meta = ObjectMeta::from(&o);
        return Ok(PdfHighlight {
            note: meta.id,
            title: meta.title.unwrap_or_else(|| "the page".into()),
            page: None,
            line: String::new(),
            made: false,
            marked: true,
        });
    }
    let page = asset.as_ref().and_then(|a| page_of(&a.body, text));
    let file = asset.as_ref().and_then(|a| a.title.clone()).unwrap_or_else(|| "the PDF".into());
    let line = pdf_line(&hex, text, page);
    let (mut note, made) = match note_about(store, &hex)? {
        Some(n) => (n, false),
        None => {
            let draft = crate::log::NoteDraft {
                title: format!("Highlights: {file}"),
                body: format!("[{}](asset:sha256-{hex})\n", file.replace(['[', ']'], "")),
                tags: vec!["paper".into()],
                start: String::new(),
                props: Default::default(),
            };
            let made = crate::log::create_notes(store, vault, &[draft])?;
            let id: Id = made[0].id.parse().map_err(|_| StoreError::Parse("new note id".into()))?;
            let mut n = store.get(id)?.ok_or(StoreError::NotFound(id))?;
            n.assets = vec![format!("sha256:{hex}")];
            (n, true)
        }
    };
    // After a list, the next item; after prose, a blank line first.
    let body = note.body.trim_end_matches('\n');
    let last = body.lines().next_back().unwrap_or("").trim_start();
    let sep = if body.is_empty() {
        ""
    } else if last.starts_with("- ") {
        "\n"
    } else {
        "\n\n"
    };
    note.body = format!("{body}{sep}{line}\n");
    note.updated = time::OffsetDateTime::now_utc();
    store.put(&note)?;
    let meta = ObjectMeta::from(&note);
    Ok(PdfHighlight {
        note: meta.id,
        title: meta.title.unwrap_or_else(|| "Untitled".into()),
        page,
        line,
        made,
        marked: false,
    })
}

/// Notes under review whose `review` day has come (`review ≤ today`; days as `YYYY-MM-DD` compare as
/// text), the longest-waiting first. At most 50.
pub fn reviews(store: &dyn Store, today: &str) -> Result<Vec<ObjectMeta>, StoreError> {
    let q = Query { filter: crate::thread::notes_base(), ..Default::default() };
    let day = |o: &ObjectMeta| -> String {
        o.props
            .get("review")
            .and_then(|v| v.as_str())
            .map(|s| s.chars().take(10).collect())
            .unwrap_or_default()
    };
    let mut due: Vec<ObjectMeta> = store
        .query(&q)?
        .rows
        .iter()
        .map(ObjectMeta::from)
        .filter(|m| {
            let d = day(m);
            d.len() == 10 && d.as_str() <= today
        })
        .collect();
    due.sort_by_key(day);
    due.truncate(50);
    Ok(due)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Case {
        body: String,
        spans: Vec<Want>,
    }
    #[derive(serde::Deserialize)]
    struct Want {
        text: String,
        place: Option<String>,
    }
    #[derive(serde::Deserialize)]
    struct Fixtures {
        spans: Vec<Case>,
        #[serde(rename = "pageWraps")]
        page_wraps: Vec<PageCase>,
    }
    #[derive(serde::Deserialize)]
    struct PageCase {
        body: String,
        text: String,
        #[serde(default)]
        before: String,
        want: Option<String>,
    }

    /// A page's selection is marked in its copy as the UI's `pickRange` + `wrap` would mark it.
    #[test]
    fn page_wraps_match_the_shared_fixtures() {
        let raw = include_str!("../../../ui/src/lib/highlight.fixtures.json");
        let f: Fixtures = serde_json::from_str(raw).unwrap();
        for c in f.page_wraps {
            assert_eq!(wrap_words(&c.body, &c.text, &c.before), c.want, "body: {:?}", c.body);
        }
    }

    /// The page's kept note is marked, and Undo takes the marks off again; no kept copy: none.
    #[test]
    fn a_page_highlight_marks_its_kept_note_and_undo_takes_it_back() {
        let mut s = fm_core::MemoryStore::new();
        let mut kept = note("Ants", "Leafcutter ants farm a fungus.", 0);
        kept.extra.insert(
            "source_url".into(),
            fm_model::PropertyValue::Text("https://example.org/ants".into()),
        );
        s.put(&kept).unwrap();
        let none = highlight_page(&mut s, "https://example.org/other", "farm", "").unwrap();
        assert_eq!(none.note, None);
        let r =
            highlight_page(&mut s, "https://example.org/ants#top", "farm a fungus", "").unwrap();
        assert_eq!(r.note.as_deref(), Some(kept.id.to_string().as_str()));
        assert_eq!(s.get(kept.id).unwrap().unwrap().body, "Leafcutter ants ==farm a fungus==.");
        highlight_undo(&mut s, &kept.id.to_string(), "farm a fungus", "").unwrap();
        assert_eq!(s.get(kept.id).unwrap().unwrap().body, "Leafcutter ants farm a fungus.");
        assert!(highlight_undo(&mut s, &kept.id.to_string(), "farm a fungus", "").is_err());
    }

    /// The UI and the server agree on what a highlight is: the same cases, read from one file.
    #[test]
    fn spans_match_the_shared_fixtures() {
        let raw = include_str!("../../../ui/src/lib/highlight.fixtures.json");
        let f: Fixtures = serde_json::from_str(raw).unwrap();
        for c in f.spans {
            let got = highlight_spans(&c.body);
            let want: Vec<Span> =
                c.spans.into_iter().map(|w| Span { text: w.text, place: w.place }).collect();
            assert_eq!(got, want, "body: {:?}", c.body);
        }
    }

    fn note(title: &str, body: &str, minutes_ago: i64) -> Object {
        let mut o = Object::new(fm_model::Kind::Note, body);
        o.title = Some(title.into());
        o.updated = time::OffsetDateTime::now_utc() - time::Duration::minutes(minutes_ago);
        o
    }

    /// `((` asks once: the notes open beside come first, then the most recently changed; the limit
    /// holds; a note with no highlight gives none.
    #[test]
    fn highlights_put_the_near_notes_first_then_the_newest() {
        let mut s = fm_core::MemoryStore::new();
        let old = note("Old", "==old one==", 60);
        let new = note("New", "==new one== and ==second==", 1);
        let none = note("None", "nothing marked", 0);
        for o in [&old, &new, &none] {
            s.put(o).unwrap();
        }
        let words = |h: Vec<Highlight>| h.into_iter().map(|h| h.text).collect::<Vec<_>>();
        assert_eq!(words(highlights(&s, &[], 200).unwrap()), ["new one", "second", "old one"]);
        assert_eq!(
            words(highlights(&s, &[old.id.to_string()], 200).unwrap()),
            ["old one", "new one", "second"]
        );
        assert_eq!(words(highlights(&s, &[], 2).unwrap()), ["new one", "second"]);
    }

    /// A note comes back on its `review` day or after, the longest-waiting first; a later day, or
    /// none, is not listed.
    #[test]
    fn reviews_lists_the_notes_whose_day_has_come() {
        let mut s = fm_core::MemoryStore::new();
        let mut due = |t: &str, day: &str| {
            let mut o = note(t, "x", 0);
            if !day.is_empty() {
                o.extra.insert("review".into(), fm_model::PropertyValue::Text(day.into()));
            }
            s.put(&o).unwrap();
        };
        due("Today", "2026-11-29");
        due("Waiting longer", "2026-11-20");
        due("Later", "2026-12-04");
        due("Never", "");
        let got: Vec<_> =
            reviews(&s, "2026-11-29").unwrap().into_iter().map(|m| m.title.unwrap()).collect();
        assert_eq!(got, ["Waiting longer", "Today"]);
    }

    #[test]
    fn a_page_is_counted_from_the_form_feeds_and_a_broken_word_is_joined() {
        let pdf = "Abstract words here.\u{c}The trans-\nformer attends to\nall positions.\u{c}End.";
        assert_eq!(page_of(pdf, "abstract words"), Some(1));
        assert_eq!(page_of(pdf, "The transformer attends to all positions"), Some(2));
        assert_eq!(page_of(pdf, "End."), Some(3));
        assert_eq!(page_of(pdf, "all positions. End."), Some(2));
        assert_eq!(page_of(pdf, "not in it"), None);
        assert_eq!(page_of("", "x"), None);
    }

    #[test]
    fn a_blob_is_named_however_its_reference_is_written() {
        let hex = "ab".repeat(32);
        for r in [
            format!("asset:sha256-{hex}"),
            format!("sha256:{hex}"),
            format!("http://127.0.0.1:8765/api/blob/asset%3Asha256-{hex}?kind=view#page=2"),
        ] {
            assert_eq!(hash_of(&r).as_deref(), Some(hex.as_str()), "{r}");
        }
        assert_eq!(hash_of("asset:sha256-abc"), None);
    }

    /// A PDF's highlight: a line with its page in the PDF's note, made on the first highlight and
    /// reused after; a passage the text does not hold is kept without a page.
    #[test]
    fn a_pdf_highlight_is_a_line_with_its_page_in_the_pdfs_note() {
        let hex = "cd".repeat(32);
        let mut s = fm_core::MemoryStore::new();
        let mut asset =
            Object::new(Kind::Asset, "Intro.\u{c}Ants farm a fungus\nunderground.\u{c}End.");
        asset.title = Some("ants.pdf".into());
        asset.assets = vec![format!("sha256:{hex}")];
        s.put(&asset).unwrap();
        let reference = format!("asset:sha256-{hex}");

        let first =
            highlight_pdf(&mut s, "", &reference, "Ants farm a fungus underground", "").unwrap();
        assert!(first.made);
        assert_eq!(first.page, Some(2));
        assert_eq!(first.title, "Highlights: ants.pdf");
        assert_eq!(
            first.line,
            format!("- ==Ants farm a fungus underground== — [p. 2](asset:sha256-{hex}#page=2&search=Ants%20farm%20a%20fungus%20underground&phrase=true)")
        );
        let second = highlight_pdf(&mut s, "", &reference, "not in the text", "").unwrap();
        assert!(!second.made);
        assert_eq!(second.note, first.note);
        assert_eq!(second.page, None);

        let n = s.get(first.note.parse().unwrap()).unwrap().unwrap();
        assert!(n.tags.contains(&"paper".to_string()));
        assert_eq!(
            n.body,
            format!("[ants.pdf](asset:sha256-{hex})\n\n{}\n{}\n", first.line, second.line)
        );
        // `((` reads them, with the page as the place.
        let spans = highlight_spans(&n.body);
        assert_eq!(spans.len(), 2);
        assert!(spans[0].place.as_deref().unwrap().contains("#page=2"));
    }

    /// Highlighting in a saved page's copy marks the words in the note keeping the page.
    #[test]
    fn a_highlight_in_a_saved_copy_marks_the_note_keeping_the_page() {
        let hex = "ef".repeat(32);
        let mut s = fm_core::MemoryStore::new();
        let mut copy = Object::new(Kind::Asset, "");
        copy.assets = vec![format!("sha256:{hex}")];
        copy.extra.insert("mime".into(), fm_model::PropertyValue::Text("text/html".into()));
        s.put(&copy).unwrap();
        let page =
            note("Ants", &format!("Ants farm a fungus.\n\n[The copy](asset:sha256-{hex})\n"), 0);
        s.put(&page).unwrap();
        let r = highlight_pdf(&mut s, "", &format!("sha256:{hex}"), "farm a fungus", "").unwrap();
        assert!(r.marked && r.line.is_empty());
        assert_eq!(r.note, page.id.to_string());
        assert!(s.get(page.id).unwrap().unwrap().body.starts_with("Ants ==farm a fungus==."));
    }

    #[test]
    fn plain_keeps_the_words_only() {
        assert_eq!(plain("a **b** [c](https://x.org) `d`\n e"), "a b c d e");
        assert_eq!(plain("![alt](asset:sha256-0) and [x]{.blue}"), "alt and x");
        assert_eq!(plain("[not a link] here"), "[not a link] here");
    }
}
