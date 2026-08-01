const SPEAKER_ALIASES = { "nature's Life": 'Naimal Arain' };
/**
 * Fathom External API client.
 *
 * No dependencies — Node 24 native fetch. Reads FATHOM_API_KEY from the
 * environment, falling back to ~/.openclaw/.env so the script works both
 * under systemd (which loads that file) and from an interactive shell
 * (which does not).
 *
 * Run directly to inspect output:
 *   node fetch-meetings.mjs            # new meetings only
 *   node fetch-meetings.mjs --all      # ignore the watermark
 *   node fetch-meetings.mjs --text     # flattened transcript, human readable
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { loadState, isNew } from './state.mjs';

const API_BASE = 'https://api.fathom.ai/external/v1';

// NOTE: the response returns `next_cursor`, but the request parameter name is
// not documented in the response body. `cursor` is the convention. If you see
// the same first page repeating, this is the thing to change.
const CURSOR_PARAM = 'cursor';

const MAX_PAGES = 10;

async function loadApiKey() {
  if (process.env.FATHOM_API_KEY) return process.env.FATHOM_API_KEY;

  const envPath = resolve(homedir(), '.openclaw/.env');
  try {
    const raw = await readFile(envPath, 'utf8');
    for (const line of raw.split('\n')) {
      const match = line.match(/^\s*(?:export\s+)?FATHOM_API_KEY\s*=\s*(.*)$/);
      if (match) {
        return match[1].trim().replace(/^["']|["']$/g, '');
      }
    }
  } catch {
    // fall through to the error below
  }

  throw new Error(
    `FATHOM_API_KEY not found in the environment or in ${envPath}.\n` +
    `Check it with: grep FATHOM_API_KEY ~/.openclaw/.env`
  );
}

async function requestPage(apiKey, cursor) {
  const url = new URL(`${API_BASE}/meetings`);
  url.searchParams.set('include_transcript', 'true');
  if (cursor) url.searchParams.set(CURSOR_PARAM, cursor);

  const res = await fetch(url, {
    headers: { 'X-Api-Key': apiKey },
  });

  if (res.status === 401) {
    throw new Error('Fathom rejected the API key (401). Regenerate it in Fathom settings.');
  }
  if (res.status === 429) {
    throw new Error('Fathom rate limit hit (429). Limit is 60 calls per 60s.');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Fathom returned ${res.status}: ${body.slice(0, 300)}`);
  }

  return res.json();
}

/**
 * Fetch meetings, walking pagination until exhausted or `stopWhen` says stop.
 *
 * Results appear newest-first, so once we hit an already-seen meeting there is
 * nothing older worth fetching — we stop early rather than paging through the
 * entire account history on every poll.
 */
export async function fetchMeetings({ stopWhen = null, maxPages = MAX_PAGES } = {}) {
  const apiKey = await loadApiKey();
  const collected = [];
  let cursor = null;
  let pages = 0;

  while (pages < maxPages) {
    const page = await requestPage(apiKey, cursor);
    pages += 1;

    const items = page.items ?? [];
    for (const meeting of items) {
      if (stopWhen && stopWhen(meeting)) {
        return collected;
      }
      collected.push(meeting);
    }

    cursor = page.next_cursor || null;
    if (!cursor || items.length === 0) break;
  }

  return collected;
}

/**
 * Meetings not yet processed, oldest-first so they get summarized in order.
 */
export async function fetchNewMeetings() {
  const state = await loadState();
  const meetings = await fetchMeetings({
    stopWhen: (meeting) => !isNew(meeting, state),
  });
  return meetings.reverse();
}

/**
 * Flatten the transcript array into text for the model.
 *
 * Consecutive turns from the same speaker are merged — Fathom splits on
 * sentence boundaries, which produces very choppy input otherwise.
 *
 * WARNING: speaker attribution from Fathom is unreliable on two-party calls.
 * Treat `display_name` as a weak hint. Prefer explicit textual cues
 * ("Natalia, can you…", "I'll…") when assigning owners.
 */
export function transcriptToText(meeting) {
  const turns = meeting.transcript ?? [];
  if (turns.length === 0) return '';

  const merged = [];
  for (const turn of turns) {
    const raw = turn.speaker?.display_name ?? 'Unknown';
    const speaker = SPEAKER_ALIASES[raw] ?? raw;
    const last = merged[merged.length - 1];
    if (last && last.speaker === speaker) {
      last.text += ' ' + turn.text;
    } else {
      merged.push({ speaker, text: turn.text, timestamp: turn.timestamp });
    }
  }

  return merged
    .map((t) => `[${t.timestamp}] ${t.speaker}: ${t.text}`)
    .join('\n');
}

/**
 * Strip to the fields the summarizer actually needs. Keeps the model's
 * context small and stops it from latching onto irrelevant metadata.
 */
export function toSummaryInput(meeting) {
  return {
    title: meeting.meeting_title || meeting.title || 'Untitled meeting',
    date: meeting.recording_start_time || meeting.created_at,
    duration_minutes: durationMinutes(meeting),
    participants: [
      ...new Set((meeting.transcript ?? []).map((t) => t.speaker?.display_name).filter(Boolean)),
    ],
    share_url: meeting.share_url ?? meeting.url ?? null,
    recording_id: meeting.recording_id,
    transcript: transcriptToText(meeting),
  };
}

function durationMinutes(meeting) {
  const { recording_start_time: start, recording_end_time: end } = meeting;
  if (!start || !end) return null;
  return Math.round((new Date(end) - new Date(start)) / 60000);
}

// --- CLI ---------------------------------------------------------------

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());

if (isMain) {
  const args = new Set(process.argv.slice(2));

  try {
    const meetings = args.has('--all') ? await fetchMeetings() : await fetchNewMeetings();

    if (meetings.length === 0) {
      console.log('No new meetings.');
      process.exit(0);
    }

    if (args.has('--text')) {
      for (const meeting of meetings) {
        const input = toSummaryInput(meeting);
        console.log(`\n=== ${input.title} — ${input.date} (${input.duration_minutes} min) ===`);
        console.log(`Participants: ${input.participants.join(', ')}\n`);
        console.log(input.transcript);
      }
    } else {
      console.log(JSON.stringify(meetings.map(toSummaryInput), null, 2));
    }
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
}
