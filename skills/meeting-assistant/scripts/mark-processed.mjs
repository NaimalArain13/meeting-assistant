#!/usr/bin/env node
/**
 * Advance the watermark past one or more meetings.
 *
 * Run this ONLY after the summary has been successfully delivered. Running it
 * early means a delivery failure silently loses the meeting forever.
 *
 *   node mark-processed.mjs 169344783
 *   node mark-processed.mjs 169344783 169344999
 *   node mark-processed.mjs --status        # inspect without changing anything
 */

import { loadState, saveState, markProcessed, STATE_PATH } from './state.mjs';
import { fetchMeetings } from './fetch-meetings.mjs';

const args = process.argv.slice(2);

if (args.includes('--status')) {
  const state = await loadState();
  console.log(`State file: ${STATE_PATH}`);
  console.log(`Watermark:  ${state.lastCreatedAt ?? '(none — every meeting is new)'}`);
  console.log(`Seen IDs:   ${state.seenRecordingIds.length}`);
  process.exit(0);
}

const ids = args.map(Number).filter((n) => Number.isInteger(n) && n > 0);

if (ids.length === 0) {
  console.error('Usage: node mark-processed.mjs <recording_id> [recording_id...]');
  console.error('       node mark-processed.mjs --status');
  process.exit(1);
}

try {
  // Look the meetings up so the watermark advances to their real created_at
  // rather than to "now" — which would skip anything recorded in between.
  const all = await fetchMeetings();
  const matched = all.filter((m) => ids.includes(m.recording_id));

  const missing = ids.filter((id) => !matched.some((m) => m.recording_id === id));
  if (missing.length > 0) {
    console.error(`Not found in the Fathom response: ${missing.join(', ')}`);
    console.error('Nothing was marked. Check the recording IDs.');
    process.exit(1);
  }

  const state = await loadState();
  const updated = markProcessed(matched, state);
  await saveState(updated);

  for (const meeting of matched) {
    const title = meeting.meeting_title || meeting.title || 'Untitled';
    console.log(`Marked processed: ${meeting.recording_id} — ${title}`);
  }
  console.log(`Watermark now: ${updated.lastCreatedAt}`);
} catch (err) {
  console.error(`ERROR: ${err.message}`);
  process.exit(1);
}
