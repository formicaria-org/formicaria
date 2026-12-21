/// **Two edits of one note, put together when they touch different parts** (2026-12-21,
/// `decisions.md#sync`). A save is refused when the note changed on disk since it was loaded: a
/// passage brought in from another tab, the assistant, another device. Most often the two edits are
/// far apart (words typed in the middle, a passage added at the end), and nobody needs to be asked.
///
/// Each side is read as the one replacement that turns `base` into it (`smallestChange`, the same
/// the editor applies an outside change by). Two replacements that do not meet are applied together.
/// Ones that meet or touch, two insertions at the same place among them, are left to the person:
/// `null`, and the note shows both versions as before.
import { smallestChange } from './editor/change';

export function mergeEdits(base: string, mine: string, theirs: string): string | null {
  if (mine === theirs || theirs === base) return mine;
  if (mine === base) return theirs;
  const a = smallestChange(base, mine)!;
  const b = smallestChange(base, theirs)!;
  const [first, second] = a.from <= b.from ? [a, b] : [b, a];
  if (first.to >= second.from) return null;
  return (
    base.slice(0, first.from) +
    first.insert +
    base.slice(first.to, second.from) +
    second.insert +
    base.slice(second.to)
  );
}
