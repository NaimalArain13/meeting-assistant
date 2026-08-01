# Milestone 2 — Fathom Transcription and Summary Delivery

**Environment:** WSL2 (Ubuntu) on Windows 11 · OpenClaw 2026.7.1-2 · system Node 24
**Outcome:** Fathom transcripts fetched over REST, summarised and extracted into structured action items by a custom skill, delivered to Discord as formatted messages.
**Status:** Delivery path complete and verified manually. Scheduling (cron) deferred to Milestone 4.

---

## 1. How the pipeline actually works

```
Fathom  ──REST──►  fetch-meetings.mjs  ──►  meeting-assistant skill  ──►  Discord
  │                        │                        │
  │                   watermark               SKILL.md +
  │                (last-seen.json)        reference/ + scripts/
  │
  └── polled, not pushed
```

Four architectural points worth stating up front, because most of the errors in Section 3 follow from them.

**Transcripts are pulled, not pushed.** Fathom supports webhooks, but webhooks require a publicly reachable URL — which from WSL2 means a tunnel, which means one more component that can fail during a demo. Polling needs nothing inbound. The trade is latency, which does not matter for a summary that arrives within twenty minutes.

**The skill is instructions, not code.** `SKILL.md` is loaded into the model's context; `reference/` and `scripts/` are not. The agent reads them only when `SKILL.md` tells it to. This is progressive disclosure — if every reference file loaded on every turn, fifty-four installed skills would exhaust the context window before any work began. The practical consequence is that paths inside `SKILL.md` must be exact, because nothing else will surface them.

**Skills are copied on install, not linked.** `openclaw skills install` copies the directory into `~/.openclaw/workspace/skills/`. The repository is the source of truth, but the running copy is separate and must be re-synced after every edit. Symlinking the two is explicitly blocked (Error 3).

**The Gateway owns execution.** As in Milestone 1, the CLI writes config to disk and nothing takes effect until `openclaw gateway restart`.

---

## 2. Stack decisions

| Slot | Choice | Reasoning |
|---|---|---|
| Transcription | Fathom | Real public REST API with an `X-Api-Key` header. Otter has no usable public API. |
| Access method | Direct REST | See below — MCP was evaluated and rejected. |
| Retrieval | Polling | No public URL required. |
| Deduplication | Timestamp watermark + recording-ID set | Timestamps alone collide; IDs alone cannot bound the query. |
| Summarisation | Sonnet via the agent | Extraction quality matters; Opus is not required and costs more quota. |

### Why not MCP

Fathom operates an official remote MCP server at `https://api.fathom.ai/mcp` (Streamable HTTP, OAuth). It was evaluated and rejected for this milestone:

- **OAuth is a poor fit for headless operation.** The summariser will eventually run under systemd cron with no interactive session. An OAuth token that expires mid-week produces a job that fails silently.
- **An API key already existed** and authenticates with a single header.
- **The poller cannot use MCP at all.** The planned `meeting-watch` job is a `--command` type job — it runs a script with no agent turn, so no MCP tools are in scope. A plain REST fetch script is therefore required regardless of what the summariser uses.

Community stdio MCP servers (`@lengelhard/fathom-mcp` and several GitHub-only forks) were also rejected as an unnecessary dependency on unmaintained code. Note that the bare package name `fathom-mcp` referenced in earlier planning notes does not resolve to a maintained npm package.

---

## 3. Procedure

### Step 1 — Fathom account and API key

Create the account, then set recording preferences. Fathom auto-records based on calendar events, so an ad-hoc `meet.google.com` link created outside the calendar will not be recorded — the meeting must exist as a calendar event with a Meet link attached, on the account connected to Fathom.

Generate the API key from account settings.

### Step 2 — Store the key

```bash
cat >> ~/.openclaw/.env <<'EOF'
FATHOM_API_KEY=your_key_here
EOF
chmod 600 ~/.openclaw/.env
```

Same reasoning as the Discord token in Milestone 1: the Gateway runs as a systemd user service and does not inherit the interactive shell environment. A shell `export` works until the next restart and then vanishes.

### Step 3 — Verify the key before writing anything

```bash
source ~/.openclaw/.env
curl -s -H "X-Api-Key: $FATHOM_API_KEY" \
  "https://api.fathom.ai/external/v1/meetings?include_transcript=true"
```

A `401` means the key or header name is wrong. A `200` with `{"items":[],...}` means the key is valid and no meetings have been recorded yet — which is the expected first result.

### Step 4 — Record test meetings

Test meetings should be scripted deliberately. Extraction can only be evaluated against material that contains known, countable items. The reference call was written to exercise each rung of the owner-detection ladder plus one deliberate false positive:

| Item | Tests |
|---|---|
| "Natalia, can you run the regression test by Friday?" | Direct name mention, resolvable due date |
| "I'll update the invoice documentation before Wednesday." | First-person commitment |
| "Someone needs to fix the permissions check on the review screen." | Domain keyword only |
| "We should clean up that old screenshots folder at some point." | Nothing matched → Unassigned |
| "Maybe we could redesign the dashboard someday." … "Let's not put it on the list yet." | Must **not** produce an action item |

Two further practical constraints:

- **Speak English.** Fathom's transcription of Roman Urdu produces Devanagari output of poor quality, which makes extraction results uninterpretable — a failure cannot be attributed to the skill or to the transcription.
- **Transcripts are not instant.** Record at least an hour before any demo recording.

### Step 5 — Inspect the transcript structure

```bash
curl -s -H "X-Api-Key: $FATHOM_API_KEY" \
  "https://api.fathom.ai/external/v1/meetings?include_transcript=true" \
  | jq '.items[0] | keys'
```

The relevant shape:

```json
{
  "items": [{
    "meeting_title": "...",
    "recording_id": 169344783,
    "created_at": "2026-08-01T14:02:51Z",
    "recording_start_time": "...",
    "recording_end_time": "...",
    "share_url": "https://fathom.video/share/...",
    "transcript": [
      { "speaker": { "display_name": "..." }, "text": "...", "timestamp": "00:00:01" }
    ],
    "default_summary": null,
    "action_items": null
  }],
  "next_cursor": ""
}
```

Two things this reveals. `default_summary` and `action_items` are `null` — Fathom supplies no AI output on this tier, so all summarisation and extraction is the skill's responsibility. And `transcript` is an array of short turns split on sentence boundaries, not on speaker changes, which matters for Error 8.

### Step 6 — Write the scripts

```
skills/meeting-assistant/scripts/
├── fetch-meetings.mjs    # REST client, pagination, transcript flattening
├── state.mjs             # watermark load/save/compare
└── mark-processed.mjs    # advance the watermark after delivery
```

No dependencies — Node 24 native `fetch`. The scripts read `FATHOM_API_KEY` from the process environment, falling back to parsing `~/.openclaw/.env` directly so they work both under systemd and from an interactive shell.

Verify:

```bash
node scripts/fetch-meetings.mjs --all --text
node scripts/mark-processed.mjs --status
```

### Step 7 — Write the skill

```
skills/meeting-assistant/
├── SKILL.md                    # trigger, workflow, extraction rules
├── reference/
│   ├── summary-format.md       # exact Discord output template
│   └── roster.json             # speaker aliases, member keywords, Trello IDs
└── scripts/
```

`SKILL.md` frontmatter follows the bundled-skill convention, confirmed by inspecting an existing skill:

```yaml
---
name: meeting-assistant
description: Fetches new Fathom meeting transcripts, writes a summary, extracts structured action items, and posts the result to Discord. Use when asked to check for new meetings, summarize a meeting, or run in summarize mode.
user-invocable: true
---
```

`user-invocable: true` is set explicitly. The bundled `browser-automation` skill sets it to `false`, implying `true` is the default — but a cron job invokes the skill by name, so relying on an undocumented default is not worth the risk.

### Step 8 — Register the skill

```bash
openclaw skills install ~/meeting-assistant/skills/meeting-assistant
openclaw gateway restart
openclaw skills check | grep -i meeting
```

Confirm the skill appears under **Available as command**, not merely **Visible to model**. These are distinct states, and cron requires the former.

Because install copies rather than links, every subsequent edit requires a re-sync:

```bash
alias ma-sync='openclaw skills install ~/meeting-assistant/skills/meeting-assistant --force && openclaw gateway restart'
```

### Step 9 — Test through Discord

Send the exact message a cron job would send, into a dedicated test channel:

```
Run the meeting-assistant skill in summarize mode.
```

Testing through Discord rather than the CLI exercises the same delivery path cron will use, and produces the demo screenshot at the same time. Use a throwaway `#meeting-test` channel — early runs produce malformed output that would otherwise need cleaning out of the channel intended for the demo.

### Step 10 — Verify the watermark

```bash
node scripts/mark-processed.mjs --status
node scripts/fetch-meetings.mjs
```

The second command must report `No new meetings.` If it does not, the same summary will repost on every scheduled run.

---

## 4. Design decisions worth defending

**Textual cues outrank speaker attribution.** See Error 8. The owner-detection ladder tries direct name mention first, first-person commitment second, domain keyword third, and `Unassigned` last — but rungs 1 and 3 read the text, and only rung 2 consults the speaker field. Rung 2 is capped at medium confidence for that reason.

**The watermark advances only after successful delivery.** Advancing it at fetch time is simpler, but a Discord failure would then silently and permanently lose a meeting. The current order retries on the next run instead.

**State lives outside the skill directory.** `~/.openclaw/meeting-assistant/last-seen.json`, not `skills/meeting-assistant/state/`. See Error 6.

**Silence is the default.** If no new meetings exist, the skill posts nothing. A twenty-minute cron that reports "nothing new" produces seventy-two messages a day and trains the reader to ignore the channel.

**Low-confidence items are flagged, not dropped.** A visible `⚠️` item can be ignored by a reader; a silently dropped one cannot be recovered.

---

## 5. Errors encountered

### Error 1 — `jq` not installed

**Symptom:** `Command 'jq' not found`.

**Impact.** Larger than it appears. The log-reading command documented in Milestone 1 depends on `jq`, meaning it had never actually run. OpenClaw writes JSON lines, which are unreadable raw.

**Fix:** `sudo apt install jq` — the apt version (1.8.1) is newer than the snap version (1.5).

---

### Error 2 — API ignores the `limit` parameter

**Symptom:** a request with `limit=1` returned `{"items":[...],"limit":10}`.

**Root cause.** The parameter is either named differently or clamped to a minimum.

**Consequence.** Pagination must follow `next_cursor` rather than relying on `limit`, and watermark comparison must happen client-side. The request-side cursor parameter name is undocumented in the response body; `cursor` was assumed and later confirmed correct when a second meeting exercised pagination.

---

### Error 3 — Symlinked skill silently ignored (corrects Milestone 1, Section 4)

**Symptom:** the skill directory was present and complete at `~/.openclaw/workspace/skills/meeting-assistant/` via symlink, `ls -R` through the link showed every file, but `openclaw skills check` did not list the skill at all — no error, simply absent.

**Diagnosis path.** File encoding was ruled out first (`file` reported UTF-8, `xxd` showed the frontmatter opening as `2d2d 2d0a` — `---\n`, no CRLF, no BOM). The logs then gave the answer directly:

```
Skipping escaped skill path outside its configured root.
```

**Root cause.** The skill scanner resolves symlinks and rejects any target outside the configured skills root. A symlink into `~/meeting-assistant/` "escapes" that root. This is a deliberate sandbox boundary, not a bug.

**Fix:**
```bash
rm -rf ~/.openclaw/workspace/skills/meeting-assistant
openclaw skills install ~/meeting-assistant/skills/meeting-assistant
```

**Correction.** Milestone 1, Section 4 recommends the symlink approach. It does not work in OpenClaw 2026.7.1-2. Use `skills install` and accept the copy-and-resync workflow.

**Lesson.** This repeats the Milestone 1 pattern exactly: an *absent* item and an *errored* item are different signals. Absent means it never loaded — check registration and discovery before inspecting content.

---

### Error 4 — Windows `Zone.Identifier` files

**Symptom:** `fetch-meetings.mjs:Zone.Identifier` alongside each script.

**Root cause.** NTFS alternate data streams attached by Windows when a file is downloaded, carried across when copying from a Windows path into WSL.

**Fix:**
```bash
find ~/meeting-assistant -name "*:Zone.Identifier" -delete
```

Harmless, but they clutter the repository and will be committed if not removed.

---

### Error 5 — `skills install` refuses to overwrite

**Symptom:** `Skill already exists at ... Re-run with force/update.`

**Root cause.** Install will not clobber an existing skill without an explicit flag.

**Consequence.** The naive alias `install && gateway restart` restarts the Gateway without having updated any files — the most deceptive possible failure, because the command appears to succeed and the skill appears to be running. Use `--force`.

---

### Error 6 — Watermark state destroyed on re-sync

**Symptom:** `mark-processed.mjs --status` reported a state path inside the repository, while the running skill executed from the installed copy — two separate state files.

**Root cause.** `STATE_PATH` resolved relative to the script directory. Because install copies the whole directory, every re-sync overwrote the installed copy's state.

**Consequence.** Each iteration cycle reset the watermark and reprocessed every meeting — the duplicate-post failure mode arriving by an unexpected route.

**Fix.** Move state outside the skill tree entirely:

```js
export const STATE_PATH =
  process.env.MEETING_ASSISTANT_STATE ??
  resolve(homedir(), '.openclaw/meeting-assistant/last-seen.json');
```

---

### Error 7 — Discord markdown swallowed the source quotes

**Symptom:** output rendered as `due 02 Aug 2026"So Natalia, can you..."` — the quote merged onto the task line instead of appearing beneath it.

**Root cause.** A line beginning `1.` is parsed by Discord as a markdown ordered list, and the following line is absorbed into the same list item. Leading-space indentation, which the format template used, is collapsed.

**Fix.** Write the number as bold text (`**1.**`) so it renders as a number without triggering list behaviour, and prefix the quote line with `↳` at column zero.

---

### Error 8 — Speaker diarization unreliable

**Symptom:** transcript speaker labels were frequently wrong. In the reference recording, one speaker is recorded thanking herself by name.

**Root cause.** Fathom splits turns on sentence boundaries rather than speaker changes, and misattributes on small calls. A single speaker commonly produces four or five consecutive turns, so consecutive labels do not alternate.

**Consequence.** Any owner-detection rule that reads the speaker field first is unsound. The rule was inverted: textual cues take precedence, the speaker field is a tie-breaker only, and attribution derived from it is capped at medium confidence.

**Note.** This turned out to be an accurate reflection of real conditions rather than a defect in the test setup, and the resulting design is more robust for it.

---

### Error 9 — Roman Urdu transcribed as Devanagari

**Symptom:** a second test call conducted in Roman Urdu produced `"मैं Trello पे action cards बना दोगी कर."` and mis-assigned its owner.

**Root cause.** Fathom is English-first. Mixed-language speech produces low-quality output in an unexpected script.

**Fix.** Conduct all test meetings in English. The affected meeting was excluded from the demo by pre-marking its `recording_id` as processed.

---

### Error 10 — Multiple meetings merged into one message

**Symptom:** a run processing two meetings produced a single message opening "Both processed. Here are the two summaries."

**Root cause.** `SKILL.md` specified one message per meeting but did not prohibit a wrapper narrative.

**Fix.** State explicitly that each message must be self-contained with no preamble, because that is how it will appear when posted by cron rather than in reply to a human.

---

## 6. Verification commands

```bash
# key and API
source ~/.openclaw/.env
curl -s -H "X-Api-Key: $FATHOM_API_KEY" \
  "https://api.fathom.ai/external/v1/meetings?include_transcript=true" | jq '.items | length'

# scripts
node scripts/fetch-meetings.mjs --all --text     # flattened transcript
node scripts/fetch-meetings.mjs                  # new meetings only
node scripts/mark-processed.mjs --status         # inspect watermark

# skill registration
openclaw skills check | grep -i meeting
openclaw skills info meeting-assistant
openclaw skills list

# after any edit
ma-sync

# logs
grep -i "skill\|meeting" /tmp/openclaw/openclaw-$(date +%F).log | tail -30 | jq -r '.message'
```

---

## 7. Result

A recorded meeting produces a Discord message containing a three-to-five bullet summary, a separate decisions section, and numbered action items with owner, due date, verbatim source quote, and a confidence marker on uncertain items.

Verified against the reference call: four action items extracted with correct owners across all four rungs of the ladder, both decisions separated from the summary, the deliberately deferred item correctly excluded, and the already-completed rounding fix correctly treated as context rather than a task.

---

## 8. Notes for Milestone 3

**Trello no longer needs an MCP server.** OpenClaw ships a bundled `trello` skill ("Manage Trello boards, lists, and cards via the Trello REST API"), currently disabled. This replaces the planned `@delorenj/mcp-server-trello` dependency and removes one item from the risk list. It requires enabling plus `TRELLO_API_KEY` and `TRELLO_TOKEN` in `~/.openclaw/.env`.

**`roster.json` already holds `trelloId` fields**, currently placeholders. Populating them completes the assignment path from extracted action item to assigned card.

**Duplicate-card protection must be built with the feature, not after it.** The watermark handles duplicate summaries; card creation needs its own guard — a title search before creation.

**Cron remains outstanding.** The `meeting-summarize` job, the `--command` type `meeting-watch` poller, and `--tz Asia/Karachi` are all still to be configured. The model allowlist has been verified to contain the `sonnet` alias, so `--model sonnet` will resolve; cron model overrides fail validation rather than falling back, so this check mattered.
