//! **Highlights and reviews** (`decisions.md` 2026-11-29): reading, writing from what was read, and
//! coming back to it.
//!
//! - A highlight is `==words==` in a note's own text (a PDF's are list lines in its paper note,
//!   ending in a link to the page). [`highlights`] lists them for the editor's `((`, scanning bodies
//!   the way `backlinks` does — only when `((` is typed, never indexed.
//! - A note under review carries `review` (a day) and `review_gap` (days, as text); [`reviews`] lists
//!   those due. It is not `due`: only a task is overdue.
//!
//! [`highlight_spans`] must agree with the UI's `spans` (`ui/src/lib/highlight.ts`) on what counts as
//! a highlight: both read `ui/src/lib/highlight.fixtures.json` in their tests.

use crate::dto::ObjectMeta;
use fm_core::{Store, StoreError};
use fm_model::{Id, Object};
use fm_query::{Query, SortKey};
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
        let line_end = body[to..].find('\n').map_or(body.len(), |k| to + k);
        let place = asset_link(&body[to..line_end]);
        out.push(Span { text: plain(inner), place });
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
    fn plain_keeps_the_words_only() {
        assert_eq!(plain("a **b** [c](https://x.org) `d`\n e"), "a b c d e");
        assert_eq!(plain("![alt](asset:sha256-0) and [x]{.blue}"), "alt and x");
        assert_eq!(plain("[not a link] here"), "[not a link] here");
    }
}
