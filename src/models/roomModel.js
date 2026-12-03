/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Room model: all DB access for rooms uses the shared pool from src/db.js.
 * Use pool.execute() for parameterized queries (e.g. Join Room, update state).
 */
const crypto = require('node:crypto');
const db = require('../db.js');

const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Exclude confusing chars (0,O,1,I)

/**
 * @typedef {Object} RoomState
 * @property {string} [phase] - LOBBY | PLAYING | etc.
 * @property {string} [canvas] - Fabric.js JSON string (board objects)
 * @property {number} [active_narrator_id] - Current turn user id
 * @property {Object} [deck_states] - e.g. { "movement": [id, id], "encounter": [id] }
 */

/**
 * @typedef {Object} RoomRow
 * @property {number} id
 * @property {string} room_code - Short code (e.g. JWAY-XYZ)
 * @property {string} room_name
 * @property {number} max_players
 * @property {boolean} is_private
 * @property {number} created_by
 * @property {RoomState|null} current_state - Full Fabric.js board + game metadata
 * @property {Date} created_at
 */

/**
 * Generates a unique 8-character uppercase room code (e.g. JWAY-X8Z2).
 * @returns {string}
 */
function generateRoomCode() {
  let code = 'JWAY-';
  const bytes = crypto.randomBytes(4);
  for (let i = 0; i < 4; i++) {
    code += CHARS[bytes[i] % CHARS.length];
  }
  return code;
}

/**
 * Creates a room and the creator's journal in a single transaction.
 * Room gets phase: 'LOBBY' in current_state. On any failure, both are rolled back.
 * @param {number} userId - Verified user id (creator)
 * @param {string} roomName - Display name for the room
 * @param {{ purpose?: 'open_play'|'research', availableAt?: string|null, blackCount?: number|null, _testForceJournalFail?: boolean }} [options] - purpose: room designation (default 'open_play'); availableAt: optional join-gate datetime (server time); blackCount: per-table Countdown-card count (null = all); _testForceJournalFail: test-only
 * @returns {Promise<{ roomId: number, room_code: string }>}
 */
async function createWithJournal(userId, roomName, options = {}) {
  const purpose = options.purpose === 'research' ? 'research' : 'open_play';
  // The creator of a research room is permanently a researcher of that room
  // (see researcherModel + researcherMiddleware). Open-play creators are players.
  const creatorRoomRole = purpose === 'research' ? 'researcher' : 'player';
  // Optional scheduled opening. Stored as given (server local time) or null.
  const availableAt = options.availableAt || null;
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    let roomCode = generateRoomCode();
    let attempts = 0;
    const maxAttempts = 10;
    while (attempts < maxAttempts) {
      const { rows: existing } = await client.query('SELECT id FROM rooms WHERE room_code = $1', [roomCode]);
      if (existing.length === 0) break;
      roomCode = generateRoomCode();
      attempts++;
    }
    if (attempts >= maxAttempts) {
      throw new Error('Could not generate unique room code');
    }

    // Per-table game config chosen at creation. Black-card count is optional
    // (null/undefined = all); the table seeder reads current_state.tableConfig.
    const stateObj = { phase: 'LOBBY' };
    const tableConfig = {};
    if (options.blackCount != null) tableConfig.blackCount = options.blackCount;
    if (options.countdownEnd != null) tableConfig.countdownEnd = options.countdownEnd;
    if (Object.keys(tableConfig).length) stateObj.tableConfig = tableConfig;
    const currentState = JSON.stringify(stateObj);
    const { rows: roomRows } = await client.query(
      'INSERT INTO rooms (room_code, room_name, created_by, current_state, purpose, available_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [roomCode, roomName, userId, currentState, purpose, availableAt]
    );
    const roomId = roomRows[0].id;

    const journalRoomId = options._testForceJournalFail ? 0 : roomId;
    await client.query(
      'INSERT INTO journals (user_id, room_id, room_role) VALUES ($1, $2, $3)',
      [userId, journalRoomId, creatorRoomRole]
    );

    await client.query('COMMIT');
    return { roomId, room_code: roomCode };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Finds a room by room_code.
 * @param {string} roomCode - Room code (e.g. JWAY-X8Z2)
 * @returns {Promise<RoomRow|null>}
 */
async function findByRoomCode(roomCode) {
  const { rows } = await db.query(
    'SELECT id, room_code, room_name, max_players, is_private, purpose, demographic_questions, available_at, created_by, current_state, created_at FROM rooms WHERE room_code = $1',
    [roomCode.toUpperCase().trim()]
  );
  if (!rows.length) return null;
  // jsonb columns (current_state, demographic_questions) arrive already parsed
  // from node-postgres; no normalization needed.
  return rows[0];
}

/**
 * Lean room lookup for membership/permission gates: scalar columns plus the
 * phase extracted from current_state, but NOT the large JSONB blobs
 * (current_state.table, demographic_questions). Use this on the hot
 * socket/journal paths that only need to authorize and read the phase; use
 * findByRoomCode when the caller actually renders the board or reads demographics.
 * @param {string} roomCode
 * @returns {Promise<object|null>} { id, room_code, room_name, max_players, is_private, purpose, created_by, available_at, created_at, phase } or null
 */
async function findRoomMetaByCode(roomCode) {
  const { rows } = await db.query(
    `SELECT id, room_code, room_name, max_players, is_private, purpose, created_by,
            available_at, created_at, current_state ->> 'phase' AS phase
       FROM rooms WHERE room_code = $1`,
    [roomCode.toUpperCase().trim()]
  );
  return rows.length ? rows[0] : null;
}

/**
 * Lean membership check: returns only the journal id and room_role, without the
 * large journal JSONB columns. Use for gates that only need "is this user a
 * member, and what is their room role".
 * @param {number} userId
 * @param {number} roomId
 * @returns {Promise<{id: number, room_role: string}|null>}
 */
async function findMembership(userId, roomId) {
  const { rows } = await db.query(
    'SELECT id, room_role FROM journals WHERE user_id = $1 AND room_id = $2',
    [userId, roomId]
  );
  return rows.length ? rows[0] : null;
}

/**
 * The stored piece picture (a PNG data URL) of a room member: '' when they have
 * none, null when the user is not a member of the room at all.
 * @returns {Promise<string|null>}
 */
async function findPiece(userId, roomId) {
  const { rows } = await db.query(
    "SELECT coalesce(character_data ->> 'piece', '') AS piece FROM journals WHERE user_id = $1 AND room_id = $2",
    [userId, roomId]
  );
  return rows.length ? rows[0].piece : null;
}

/** The drawing id under review for a member's uploaded character picture, or null. */
async function findUploadReviewId(userId, roomId) {
  const { rows } = await db.query(
    "SELECT character_data -> 'upload_review' ->> 'id' AS id, character_data -> 'upload_review' ->> 'hash' AS hash FROM journals WHERE user_id = $1 AND room_id = $2",
    [userId, roomId]
  );
  return rows.length && rows[0].id ? { id: rows[0].id, hash: rows[0].hash } : null;
}

/**
 * Returns the subset of the given room codes that the user is a member of, in a
 * single query (replaces a per-code findByRoomCode + membership loop). Codes are
 * normalized (upper/trim); blanks dropped.
 * @param {number} userId
 * @param {string[]} roomCodes
 * @returns {Promise<string[]>} the member room codes
 */
async function findWatchableRoomCodes(userId, roomCodes) {
  if (!Array.isArray(roomCodes) || roomCodes.length === 0) return [];
  const normalized = roomCodes
    .map((c) => (typeof c === 'string' ? c.toUpperCase().trim() : ''))
    .filter(Boolean);
  if (!normalized.length) return [];
  const { rows } = await db.query(
    `SELECT r.room_code
       FROM rooms r
       JOIN journals j ON j.room_id = r.id
      WHERE r.room_code = ANY($1) AND j.user_id = $2`,
    [normalized, userId]
  );
  return rows.map((r) => r.room_code);
}

/**
 * Finds a journal by user_id and room_id.
 * @param {number} userId
 * @param {number} roomId
 * @returns {Promise<Object|null>}
 */
async function findJournalByUserAndRoom(userId, roomId) {
  const { rows } = await db.query(
    'SELECT id, user_id, room_id, character_data, story_entries, reflection_data, room_role, demographic_answers, updated_at FROM journals WHERE user_id = $1 AND room_id = $2',
    [userId, roomId]
  );
  return rows.length ? rows[0] : null;
}

/**
 * Finds rooms the user has joined (has a journal entry).
 * @param {number} userId
 * @returns {Promise<RoomRow[]>}
 */
async function findRoomsByUserId(userId) {
  // member_count via a LEFT JOIN + GROUP BY (not a correlated per-row subquery).
  // current_state is intentionally not selected: the dashboard view never reads
  // it (only the in-room board view does), so pulling the table blob here was
  // pure over-fetch. GROUP BY r.id leans on PostgreSQL functional dependency to
  // cover all r.* columns; j.room_role and j.updated_at are listed explicitly.
  const { rows } = await db.query(
    `SELECT r.id, r.room_code, r.room_name, r.max_players, r.purpose, r.available_at,
            r.created_by, r.created_at, r.last_activity,
            COUNT(jm.id) AS member_count,
            j.room_role
     FROM rooms r
     INNER JOIN journals j ON r.id = j.room_id AND j.user_id = $1
     LEFT JOIN journals jm ON jm.room_id = r.id
     GROUP BY r.id, j.room_role, j.updated_at
     ORDER BY j.updated_at DESC`,
    [userId]
  );
  return rows;
}

/**
 * Joins a room: ensures room exists and user has a journal. Creates journal if missing.
 * New members always join as 'player' (the room_role default). Demographic answers,
 * when supplied (research rooms only), are written on the freshly created journal;
 * they are never overwritten for an existing member.
 * @param {number} userId - Verified user id
 * @param {string} roomCode - Room code (e.g. JWAY-XYZ)
 * @param {{ answers: Array<{ key: string, label: string, value: string }> }|null} [demographicAnswers] - Optional demographic responses for a research room
 * @param {object|null} [researchConsent] - The signed consent form of a research room (see roomController.readResearchConsent)
 * @returns {Promise<{ room_code: string } | null>} Room code for redirect, or null if room not found
 */
async function joinRoom(userId, roomCode, demographicAnswers = null, researchConsent = null) {
  const room = await findByRoomCode(roomCode);
  if (!room) return null;

  const journal = await findJournalByUserAndRoom(userId, room.id);
  if (!journal) {
    const answersJson =
      demographicAnswers && Array.isArray(demographicAnswers.answers) && demographicAnswers.answers.length
        ? JSON.stringify(demographicAnswers)
        : null;
    await db.query(
      'INSERT INTO journals (user_id, room_id, demographic_answers, research_consent) VALUES ($1, $2, $3, $4)',
      [userId, room.id, answersJson, researchConsent ? JSON.stringify(researchConsent) : null]
    );
  }

  return { room_code: room.room_code };
}

/**
 * Updates the phase in a room's current_state.
 * @param {string} roomCode - Room code
 * @param {string} phase - New phase (e.g. 'JOURNEY')
 * @returns {Promise<boolean>} True if updated
 */
async function updateRoomPhase(roomCode, phase) {
  // Set only the phase key server-side with jsonb_set; sibling keys (table,
  // tableConfig) are left untouched, so a concurrent table write cannot be
  // clobbered by a stale read-modify-write of the whole blob.
  const res = await db.query(
    `UPDATE rooms
        SET current_state = jsonb_set(coalesce(current_state, '{}'::jsonb), '{phase}', to_jsonb($1::text), true),
            last_activity = NOW()
      WHERE room_code = $2`,
    [phase, roomCode.toUpperCase().trim()]
  );
  return res.rowCount > 0;
}

/**
 * Persists the shared game table under current_state.table, preserving the rest
 * of current_state (phase, etc.). The blob holds the hidden pile order and is
 * never sent to clients (no view or endpoint serializes current_state), so the
 * order stays server-side. The authoritative copy lives in memory
 * (src/socket/tableState.js); this is the restart-durable mirror.
 * @param {string} roomCode
 * @param {object} table - serialized table state
 * @returns {Promise<boolean>} True if written
 */
async function saveTableState(roomCode, table) {
  // Write only the table key with jsonb_set, in one statement (no preceding
  // SELECT). Sibling keys (phase, tableConfig) are preserved even if another
  // writer changed them since this caller last read the room.
  const res = await db.query(
    `UPDATE rooms
        SET current_state = jsonb_set(coalesce(current_state, '{}'::jsonb), '{table}', $1::jsonb, true),
            last_activity = NOW()
      WHERE room_code = $2`,
    [JSON.stringify(table), roomCode.toUpperCase().trim()]
  );
  return res.rowCount > 0;
}

/**
 * Partially updates character_data in a journal. Merges with existing; does not overwrite other keys.
 * @param {number} userId - Logged-in user (Privacy: only their journal)
 * @param {number} roomId
 * @param {{ who?: string, motivation?: string }} updates - Fields to merge
 * @returns {Promise<boolean>} True if updated
 */
async function updateCharacterData(userId, roomId, updates) {
  // Shallow-merge server-side with the jsonb || operator (matches {...current,
  // ...updates}); no read-modify-write, so concurrent merges don't clobber.
  const res = await db.query(
    `UPDATE journals
        SET character_data = coalesce(character_data, '{}'::jsonb) || $1::jsonb
      WHERE user_id = $2 AND room_id = $3`,
    [JSON.stringify(updates), userId, roomId]
  );
  return res.rowCount > 0;
}

// --- Journal entries --------------------------------------------------------
// journals.story_entries is an array of { id, text, timestamp, edited? }, oldest
// first (the researcher's participant page reads the same shape). Each write is
// one statement on the array, never a read-modify-write.
const ENTRIES = `coalesce(story_entries, '[]'::jsonb)`;

/** Appends an entry, unless the journal already holds `max`. Returns the entries, or null. */
async function addStoryEntry(userId, roomId, entry, max) {
  const { rows } = await db.query(
    `UPDATE journals SET story_entries = ${ENTRIES} || jsonb_build_array($1::jsonb)
      WHERE user_id = $2 AND room_id = $3 AND jsonb_array_length(${ENTRIES}) < $4
      RETURNING story_entries`,
    [JSON.stringify(entry), userId, roomId, max]
  );
  return rows.length ? rows[0].story_entries : null;
}

/** Replaces one entry's text. Returns the entries, or null when there is no such entry. */
async function editStoryEntry(userId, roomId, entryId, text, editedAt) {
  const { rows } = await db.query(
    `UPDATE journals SET story_entries = (
        SELECT jsonb_agg(CASE WHEN e->>'id' = $3 THEN e || jsonb_build_object('text', $4::text, 'edited', $5::text) ELSE e END ORDER BY n)
          FROM jsonb_array_elements(${ENTRIES}) WITH ORDINALITY AS t(e, n))
      WHERE user_id = $1 AND room_id = $2 AND ${ENTRIES} @> jsonb_build_array(jsonb_build_object('id', $3::text))
      RETURNING story_entries`,
    [userId, roomId, entryId, text, editedAt]
  );
  return rows.length ? rows[0].story_entries : null;
}

/** Removes one entry. Returns the entries, or null when there is no such entry. */
async function deleteStoryEntry(userId, roomId, entryId) {
  const { rows } = await db.query(
    `UPDATE journals SET story_entries = (
        SELECT coalesce(jsonb_agg(e ORDER BY n) FILTER (WHERE e->>'id' <> $3), '[]'::jsonb)
          FROM jsonb_array_elements(${ENTRIES}) WITH ORDINALITY AS t(e, n))
      WHERE user_id = $1 AND room_id = $2 AND ${ENTRIES} @> jsonb_build_array(jsonb_build_object('id', $3::text))
      RETURNING story_entries`,
    [userId, roomId, entryId]
  );
  return rows.length ? rows[0].story_entries : null;
}

/** Replaces the closing character sheet (journals.reflection_data). */
async function saveReflection(userId, roomId, data) {
  const res = await db.query(
    'UPDATE journals SET reflection_data = $1::jsonb WHERE user_id = $2 AND room_id = $3',
    [JSON.stringify(data), userId, roomId]
  );
  return res.rowCount > 0;
}

/**
 * Returns true when both users have a journal in the same room. Used to gate
 * cross-user access to PII-bearing assets (avatars). Symmetric: order of
 * arguments doesn't matter. Self-comparison should be filtered before calling.
 * @param {number} userIdA
 * @param {number} userIdB
 * @returns {Promise<boolean>}
 */
async function usersShareRoom(userIdA, userIdB) {
  if (!Number.isInteger(userIdA) || !Number.isInteger(userIdB)) return false;
  if (userIdA === userIdB) return true;
  const { rows } = await db.query(
    `SELECT 1 FROM journals j1
     INNER JOIN journals j2 ON j1.room_id = j2.room_id
     WHERE j1.user_id = $1 AND j2.user_id = $2
     LIMIT 1`,
    [userIdA, userIdB]
  );
  return rows.length > 0;
}

module.exports = {
  saveReflection,
  findUploadReviewId,
  addStoryEntry,
  editStoryEntry,
  deleteStoryEntry,
  createWithJournal,
  findByRoomCode,
  findRoomMetaByCode,
  findJournalByUserAndRoom,
  findMembership,
  findPiece,
  findWatchableRoomCodes,
  findRoomsByUserId,
  joinRoom,
  updateRoomPhase,
  saveTableState,
  updateCharacterData,
  usersShareRoom,
};
