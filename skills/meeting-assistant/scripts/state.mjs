/**
 * Watermark state for the meeting poller.
 *
 * Guards against reprocessing with two mechanisms:
 *   - lastCreatedAt      : timestamp high-water mark
 *   - seenRecordingIds   : explicit ID set, catches same-second collisions
 *                          and meetings that arrive out of order
 *
 * Writes are atomic (tmp + rename) so a crash mid-write can't leave a
 * truncated JSON file that breaks every subsequent run.
 */

import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));

export const STATE_PATH =
  process.env.MEETING_ASSISTANT_STATE ??
  resolve(homedir(), '.openclaw/meeting-assistant/last-seen.json');

const MAX_SEEN_IDS = 200;

const EMPTY_STATE = {
  lastCreatedAt: null,
  seenRecordingIds: [],
};

export async function loadState() {
  try {
    const raw = await readFile(STATE_PATH, 'utf8');
    return { ...EMPTY_STATE, ...JSON.parse(raw) };
  } catch (err) {
    if (err.code === 'ENOENT') {
      // First run. Not an error.
      return { ...EMPTY_STATE };
    }
    throw new Error(
      `Could not read state file at ${STATE_PATH}: ${err.message}\n` +
        `If it is corrupt, delete it — the next run will rebuild it, ` +
        `but every existing meeting will be treated as new.`
    );
  }
}

export async function saveState(state) {
  await mkdir(dirname(STATE_PATH), { recursive: true });
  const tmpPath = `${STATE_PATH}.tmp`;
  await writeFile(tmpPath, JSON.stringify(state, null, 2) + '\n', 'utf8');
  await rename(tmpPath, STATE_PATH);
}

/**
 * Has this meeting already been processed?
 */
export function isNew(meeting, state) {
  if (meeting.recording_id != null && state.seenRecordingIds.includes(meeting.recording_id)) {
    return false;
  }
  if (!state.lastCreatedAt) {
    return true;
  }
  return new Date(meeting.created_at) > new Date(state.lastCreatedAt);
}

/**
 * Advance the watermark past the given meetings.
 * Call this only AFTER the meetings have been successfully summarized and
 * posted — otherwise a failure downstream silently swallows a meeting.
 */
export function markProcessed(meetings, state) {
  if (meetings.length === 0) return state;

  const timestamps = meetings
    .map((m) => m.created_at)
    .filter(Boolean)
    .map((t) => new Date(t).getTime());

  const newest = Math.max(
    ...timestamps,
    state.lastCreatedAt ? new Date(state.lastCreatedAt).getTime() : 0
  );

  const ids = [
    ...meetings.map((m) => m.recording_id).filter((id) => id != null),
    ...state.seenRecordingIds,
  ];

  return {
    lastCreatedAt: new Date(newest).toISOString(),
    seenRecordingIds: [...new Set(ids)].slice(0, MAX_SEEN_IDS),
  };
}
