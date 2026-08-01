---
name: meeting-assistant
description: Fetches new Fathom meeting transcripts, writes a summary, extracts structured action items, and posts the result to Discord. Use when asked to check for new meetings, summarize a meeting, run in summarize mode, or when a scheduled meeting-summarize job fires.
---

# Meeting Assistant

Turns Fathom meeting transcripts into a summary and a numbered action-item list,
posted to Discord.

## Workflow

Run these steps in order. Do not skip step 5.

1. **Fetch.** Run `node scripts/fetch-meetings.mjs` from the skill directory.
   It returns only meetings that have not been processed yet, oldest first.

2. **If the output is `No new meetings.`, stop.** Post nothing to Discord and
   say nothing further. A cron job that posts "nothing new" every 20 minutes is
   worse than one that stays quiet.

3. **For each meeting**, read the transcript and produce a summary following
   `reference/summary-format.md` exactly. Load `reference/roster.json` first —
   it is needed for owner resolution.

4. **Post one Discord message per meeting.** One meeting, one message. Never
   batch two meetings into a single message.

5. **Mark processed.** After a message posts successfully, run
   `node scripts/mark-processed.mjs <recording_id>`. If posting failed, do not
   run this — the meeting must stay unprocessed so the next run retries it.

## Summary rules

- **3 to 5 bullets. Never more.** If the meeting felt like it had eight
  points, it had three real ones and five details.
- Each bullet is one sentence. No sub-bullets.
- Write what was discussed and what state things are in — not a chronological
  replay of who said what when.
- **Decisions go in their own section**, never mixed into the summary bullets.
  A decision is a choice made between alternatives, stated as settled. It is
  not a task.
- Background context is not a decision and not an action item. If something
  was described as already fixed or already done, it belongs in the summary at
  most.

## Action item extraction

Emit each action item as:

```json
{
  "task": "imperative phrase, under 12 words",
  "owner": "Name from roster, or Unassigned",
  "due_date": "YYYY-MM-DD, or a relative phrase as spoken, or null",
  "source_quote": "verbatim from the transcript, under 20 words",
  "confidence": "high | medium | low"
}
```

### Owner resolution — try in this order, stop at the first match

1. **Direct name mention.** Someone is addressed by name and given the task:
   *"Natalia, can you run the regression test"*. Match against `name` and
   `aliases` in the roster. → `confidence: high`

2. **First-person commitment.** A speaker commits with *"I'll…"*, *"I can
   take…"*, *"leave that with me"*. Attribute to that turn's speaker. → `confidence: medium`

3. **Domain keyword.** No name anywhere, but the task text matches a member's
   `keywords` in the roster: *"someone needs to fix the permissions check"*.
   → `confidence: low`

4. **Nothing matched.** → `owner: "Unassigned"`, `confidence: low`

### Speaker attribution is unreliable — read this before using rung 2

Fathom's diarization on small calls is frequently wrong. Turns are split on
sentence boundaries, not speaker changes, and labels get swapped. In the
reference fixture, one speaker is recorded thanking herself by name.

Therefore:

- **Textual cues outrank the speaker field, always.** If the text says
  *"Natalia, can you…"*, the owner is Natalia regardless of who the transcript
  claims was speaking.
- Never resolve an owner from the speaker field alone when rung 1 or 3 could
  apply.
- When rung 2 is the only thing available, cap confidence at `medium` and
  never higher.
- Apply `speakerAliases` from the roster when displaying any speaker name.

### What is NOT an action item

Do not emit an action item when:

- The task was **explicitly deferred**. *"Let's not put it on the list yet"*,
  *"maybe someday"*, *"we should think about it"* — these are not commitments.
  This is the single most common false positive.
- It describes **work already completed**. Past tense with no follow-up.
- It is a **decision**, which belongs in its own section.
- It is **hypothetical or conditional** — *"if the client complains, we'd
  need to…"*.

When genuinely unsure, include it with `confidence: low` rather than dropping
it. A visible low-confidence item can be ignored by a reader; a silently
dropped one cannot be recovered.

### Due dates

- Resolve relative dates against the meeting date, which the fetch script
  supplies. *"by Friday"* in a Thursday meeting means the next day.
- If a date is garbled by transcription and you cannot resolve it with
  confidence, set `due_date: null`. Do not guess. Transcription errors on
  short time phrases are common — *"this sprint"* has been observed
  transcribed as *"this is when"*.

## Discord output

Format per `reference/summary-format.md`. Read that file before writing the
message — do not compose from memory.

Two rendering rules are mechanical. Apply them without judgement:

1. **Confidence maps to a marker.** `low` → prefix the task text with `⚠️ `.
   `high` and `medium` → no marker. Every action item you assigned
   `confidence: low` must carry ⚠️ in the output. An item resolved by domain
   keyword or left Unassigned is always low.

2. **`source_quote` goes on its own line.** Never on the same line as the
   task, owner, or due date. Prefix it with `↳ ` at the start of the line
   with no leading spaces — indentation collapses inside Discord lists.

Hard constraint: **Discord messages cap at 2000 characters.** If a meeting's
output would exceed that, trim summary bullets first, then `source_quote`
fields. Never drop an action item to fit.

**One message per meeting.** If several meetings are processed in one run,
send separate messages, each self-contained. Do not add a preamble like
"Here are the two summaries" — each message must stand alone, because that is
how it will look when cron posts it.

## Transcript quality

Transcripts contain ASR errors. Reconstruct obvious ones silently when the
intent is unambiguous (*"webbooks"* → webhooks, *"next frame"* → next sprint)
— but keep `source_quote` **verbatim** so it can be verified against the
recording. Do not clean up quotes.