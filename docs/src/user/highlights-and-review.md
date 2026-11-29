# Highlights, quotes and review

Reading, writing from what you read, and coming back to it later take four gestures in formicaria.

| When | Do this | What happens |
|---|---|---|
| Reading | select words → **Highlight** | the words are marked in the note you are reading |
| Writing | type **`((`** | your highlights are listed; Enter puts one in as a quote with a link back |
| Writing | press a quote's **source line** | the note it came from opens at those words |
| Studying | **⋯ → Recall**, then **Again · Good · Easy** | your highlights are covered; tap to see; the note comes back on Home when it is due |

Everything is ordinary Markdown in your notes. A highlight is `==the words==`, the same as in
Obsidian. A quote is a `>` block with a link. A review date is a property of the note. They sync and
merge like any other text, and they still read without formicaria.

## Highlight while reading

Select some words in a note you are reading (not editing). Beside formicaria's icon, a
**Highlight** button appears. Press it, or press **Ctrl+Shift+H** (the editor's highlight key; you can
change it in Settings). The words are marked in the note's own text, as `==the words==`. The line
that says *Highlighted* has **Undo**, and Ctrl+Z or the ↶ menu also take it back.

- A selection that starts or ends inside a word takes the whole word.
- A selection over several paragraphs or list items marks each one.
- A highlight that touches one you already made joins it.
- **Tap a highlight** for **Remove highlight** or **Edit here**.

When formicaria cannot tell for sure where the words are in the note's text, it says so and
marks nothing. This can happen inside code, or when the same words appear in an embedded note. It
never puts a highlight in the wrong place. Edit the note and type `==` around the words instead.

## Quote a highlight while writing: `((`

While writing a note, type **`((`**. A list of your highlights opens under the caret, from every
note, with those in the note open beside you first. Type a few words to narrow it down. Press
**Enter**, or tap one, and it goes in on lines of its own:

```markdown
> the highlighted words
>
> — [Field notes](note:01J…#:~:text=the%20highlighted%20words), 2026-11-29
```

It is a copy, so you can trim it or bold part of it without changing the note it came from.
**Esc** leaves `((` as you typed it.

Bringing a selection into a note with formicaria's icon (*Bring into a note*) makes the same kind of
quote.

## Back to the place

Press a quote's source line. The note it came from opens **at those words**, scrolled to the
middle and marked for a moment. If the words have since been changed or removed, the note still
opens and says *These words are no longer in this note*.

The link names the place by its words, not by a hidden id. This is the same way a quote from a web
page links to its passage: the words, or their first five and last five.

## Recall and review

In a note you have highlighted, open **⋯ → Recall**. Every highlight is covered, and so is the
answer of each line written as `question :: answer`:

```markdown
- What do leafcutter ants farm? :: a fungus
```

Tap a cover to see what is under it. Use **One by one** to go through them in order, or **Show all**.
In Recall a tap never opens the editor. **Back** (or **Done**) leaves it.

**Done** asks how it went:

| | Next time |
|---|---|
| **Again** | tomorrow |
| **Good** | in 3 days the first time, then twice as long as last time |
| **Easy** | in 7 days the first time, then three times as long |
| **Not now** | nothing is written |

The note keeps its next day in two properties, `review` (a day) and `review_gap` (days). On that
day, Home's **To review** card lists it, and opening it from there opens it in Recall. The card only
appears on a Home you have not set up yourself while something is due; on a Home you have set up,
add it with **Edit Home** (under *Today*). A review is never *overdue* and never appears in the Agenda: only a
task is overdue.

## Not yet

- Highlighting a page in formicaria's browser, and a PDF in its viewer, come in a later version.
  Until then, save the page (☆ or *Save page in formicaria*) and highlight it in its note. For a
  PDF, write the passage into the paper's note as a list line, for example
  `- ==the words== — [p. 4](asset:sha256-…#page=4)`. `((`, Recall and review pick it up.
- Highlights have one colour.
