# Summary Output Format

The exact shape of a Discord message. Follow it literally — consistency across
runs matters more than making any single message read well.

One meeting, one message. No preamble, no wrapper text, no "here are your
summaries". The message begins at the header line and ends at the recording link.

## Template

```
📋 **{Meeting Title}** — {DD Mon YYYY}
{duration} min · {participants, comma separated}

**Summary**
• {bullet}
• {bullet}
• {bullet}

**Decisions**
• {decision}

**Action Items**
**1.** {task} — **{Owner}** · due {date}
↳ _"{source_quote}"_

**2.** ⚠️ {task} — **{Owner}** · due {date}
↳ _"{source_quote}"_

[Recording]({share_url})
```

## Rendering rules

These two are mechanical. Apply them every time.

**Confidence → marker**

| confidence | marker |
|---|---|
| `high` | none |
| `medium` | none |
| `low` | `⚠️ ` before the task text |

Domain-keyword resolution and `Unassigned` are always `low`, so they always
carry the warning marker.

**Quote placement**

The `source_quote` is always on its own line, starting with `↳ `, with **no
leading spaces**. Never append it to the task line.

Do not use markdown auto-numbering (`1.` at line start). Discord treats it as
a list and swallows the following line into the same block, which is what
merges the quote into the task. Write `**1.**` in bold instead — it renders as
a number without triggering list behaviour.

## Other rules

- **Header** starts with the clipboard emoji, carries title and date. Date is
  `01 Aug 2026` — no timezone, no time of day.
- **Metadata line** plain, no bold. Omit duration if unknown.
- **Summary**: 3–5 bullets, `•` not `-`. One sentence each.
- **Decisions**: omit the whole section if there were none. Never print an
  empty heading or the word "None".
- **Action Items**: numbered in the order they appeared. If none, print
  `_No action items._`
- **Owner** bold, including `Unassigned` — it should be visually obvious that
  something needs picking up.
- **Due date**: `due 02 Aug 2026`, or `no due date` if null. Never omit.
- **Blank line between action items.** Without it the quotes run together.
- **Recording link** last, always.

## Worked example

```
📋 **Scope Inspect App Standup** — 01 Aug 2026
6 min · Naimal Arain, Natalia Arain

**Summary**
• Multi-provider compensation logic in the payout module is now calculating splits correctly after a second-provider rounding fix.
• The fix has not been through an end-to-end regression pass yet.
• Invoice section documentation still describes the retired single-provider flow and no longer matches the code.
• A client reported that read-only inspectors can see the edit button on the review screen; the backend rejects the write, so it is cosmetic but confusing.

**Decisions**
• Transcript retrieval will use polling rather than webhooks, to avoid needing a public URL.
• Trello integration is moving to next sprint so summaries can be finished properly first.

**Action Items**
**1.** Run full regression test on payout module — **Natalia Arain** · due 02 Aug 2026
↳ _"So Natalia, can you run the full regression test on the payout module by Friday?"_

**2.** Update invoice section documentation — **Naimal Arain** · due 05 Aug 2026
↳ _"I'll update the invoice section documentation before Wednesday."_

**3.** ⚠️ Fix permissions check on review screen — **Natalia Arain** · no due date
↳ _"someone needs to fix the permission check on the review screen"_

**4.** ⚠️ Clean up old screenshots folder — **Unassigned** · no due date
↳ _"we should clean up that old screenshot folder at some point"_

[Recording](https://fathom.video/share/RsPvdcP4esjQysiT4yG-vF3cuEzaNUo4)
```

## Self-check before sending

- Does every low-confidence item carry the warning marker?
- Is every quote on its own line starting with the arrow?
- Is there a blank line between action items?
- Does the message start at the header with no text before it?
- Is this one meeting only?

## What this example tests

| # | Rung | Note |
|---|---|---|
| 1 | Direct name mention | high confidence, "Friday" resolved against meeting date |
| 2 | First-person commitment | medium confidence |
| 3 | Domain keyword only | flagged; due date dropped, "this sprint" transcribed as "this is when" |
| 4 | Nothing matched | flagged, Unassigned |

The dashboard redesign discussed near the end must **not** appear — it was
explicitly deferred.