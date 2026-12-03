/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Room model tests (Vitest, real DB): transaction integrity for
 * createWithJournal: both room and journal roll back on failure.
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env') });
process.env.NODE_ENV = 'test';

const db = require('../../src/db.js');
const { cleanTestUsers } = require('../helpers/dbCleanup.js');
const roomModel = require('../../src/models/roomModel.js');
const userModel = require('../../src/models/userModel.js');

describe('Room Model: createWithJournal', () => {
  let dummyUserId;

  beforeAll(async () => {
    await db.query('SELECT 1 FROM users LIMIT 1');
    await db.query('SELECT 1 FROM rooms LIMIT 1');
    await cleanTestUsers(db);
  });

  afterAll(async () => {
    try {
      await cleanTestUsers(db);
    } catch {
      // ignore
    }
  });

  beforeEach(async () => {
    const random = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const username = `TEMP_USER_${random}`;
    const email = `DELETE_ME_${random}@test.journeyways.ca`;
    const { id } = await userModel.create({
      username,
      email,
      password: 'TRASH_test-password-123',
    });
    await db.query('UPDATE users SET is_verified = TRUE WHERE id = $1', [id]);
    dummyUserId = id;
  });

  afterEach(async () => {
    if (dummyUserId) {
      await db.query('DELETE FROM rooms WHERE created_by = $1', [dummyUserId]);
      await db.query('DELETE FROM users WHERE id = $1', [dummyUserId]);
      dummyUserId = null;
    }
  });

  it('should create room and journal in transaction, or rollback both on failure', async () => {
    const { roomId } = await roomModel.createWithJournal(dummyUserId, 'TRASH_Test Room');

    const { rows: roomRows } = await db.query('SELECT id, room_code, current_state FROM rooms WHERE id = $1', [roomId]);
    expect(roomRows).toHaveLength(1);
    expect(roomRows[0].room_code).toMatch(/^JWAY-[A-Z0-9]{4}$/);
    const state = typeof roomRows[0].current_state === 'string' ? JSON.parse(roomRows[0].current_state) : roomRows[0].current_state;
    expect(state).toHaveProperty('phase', 'LOBBY');

    const { rows: journalRows } = await db.query('SELECT id, user_id, room_id FROM journals WHERE user_id = $1 AND room_id = $2', [dummyUserId, roomId]);
    expect(journalRows).toHaveLength(1);
  });

  it('should rollback room and journal when journal insert fails (invalid room_id)', async () => {
    const { rows: beforeRows } = await db.query('SELECT COUNT(*) AS count FROM rooms');
    const before = beforeRows[0].count;

    try {
      await roomModel.createWithJournal(dummyUserId, 'Should Fail', { _testForceJournalFail: true });
      expect(true).toBe(false);
    } catch (err) {
      expect(err).toBeInstanceOf(Error);
    }

    const { rows: afterRows } = await db.query('SELECT COUNT(*) AS count FROM rooms');
    const after = afterRows[0].count;
    expect(Number(after)).toBe(Number(before));
  });
});

/**
 * Partial jsonb updates: updateRoomPhase / saveTableState / updateCharacterData
 * mutate a single key server-side (jsonb_set / ||) instead of read-modify-write
 * of the whole blob. The contract is that sibling keys survive an unrelated
 * write and that a missing target returns false.
 */
describe('Room Model: partial jsonb updates', () => {
  let userId;

  beforeAll(async () => {
    await cleanTestUsers(db);
    const random = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const { id } = await userModel.create({
      username: `TEMP_USER_${random}`,
      email: `DELETE_ME_${random}@test.journeyways.ca`,
      password: 'TRASH_test-password-123',
    });
    await db.query('UPDATE users SET is_verified = TRUE WHERE id = $1', [id]);
    userId = id;
  });

  afterAll(async () => {
    try {
      if (userId) {
        await db.query('DELETE FROM rooms WHERE created_by = $1', [userId]);
        await db.query('DELETE FROM users WHERE id = $1', [userId]);
      }
    } catch {
      // ignore
    }
  });

  it('updateRoomPhase sets phase and preserves the sibling tableConfig key', async () => {
    // blackCount seeds current_state.tableConfig alongside phase: 'LOBBY'.
    const { room_code } = await roomModel.createWithJournal(userId, 'TRASH_Phase Room', { blackCount: 5 });

    expect(await roomModel.updateRoomPhase(room_code, 'JOURNEY')).toBe(true);

    const room = await roomModel.findByRoomCode(room_code);
    expect(room.current_state.phase).toBe('JOURNEY');
    // The unrelated key must still be there (jsonb_set touched only {phase}).
    expect(room.current_state.tableConfig).toEqual({ blackCount: 5 });
  });

  it('saveTableState sets table and preserves phase set by a prior write', async () => {
    const { room_code } = await roomModel.createWithJournal(userId, 'TRASH_Table Room');
    await roomModel.updateRoomPhase(room_code, 'JOURNEY');

    const table = { placed: [{ id: 7, fx: 0.5, fy: 0.5 }], marker: 'X' };
    expect(await roomModel.saveTableState(room_code, table)).toBe(true);

    const room = await roomModel.findByRoomCode(room_code);
    expect(room.current_state.table).toEqual(table);
    // phase written earlier survives the table write.
    expect(room.current_state.phase).toBe('JOURNEY');
  });

  it('updateCharacterData shallow-merges: overwrites overlaps, keeps prior keys', async () => {
    const { roomId } = await roomModel.createWithJournal(userId, 'TRASH_Merge Room');

    expect(await roomModel.updateCharacterData(userId, roomId, { who: 'A', why: 'B' })).toBe(true);
    expect(await roomModel.updateCharacterData(userId, roomId, { who: 'A2', extra: 'C' })).toBe(true);

    const journal = await roomModel.findJournalByUserAndRoom(userId, roomId);
    expect(journal.character_data).toEqual({ who: 'A2', why: 'B', extra: 'C' });
  });

  it('partial updates return false when the target row is missing', async () => {
    expect(await roomModel.updateRoomPhase('JWAY-ZZZZ', 'JOURNEY')).toBe(false);
    expect(await roomModel.saveTableState('JWAY-ZZZZ', { placed: [] })).toBe(false);
    expect(await roomModel.updateCharacterData(userId, 999999999, { who: 'X' })).toBe(false);
  });
});

/**
 * Lean lookups (findRoomMetaByCode / findMembership / findWatchableRoomCodes) and
 * the dashboard query (findRoomsByUserId): the contract is that gates get the
 * scalars + phase they need WITHOUT the large JSONB blobs, that membership checks
 * are correct, and that the dashboard query returns member_count and room_role.
 */
describe('Room Model: lean lookups and dashboard query', () => {
  let owner;
  let outsider;
  let room1;
  let room2;

  beforeAll(async () => {
    await cleanTestUsers(db);
    const mk = async (tag) => {
      const random = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${tag}`;
      const { id } = await userModel.create({
        username: `TEMP_USER_${random}`,
        email: `DELETE_ME_${random}@test.journeyways.ca`,
        password: 'TRASH_test-password-123',
      });
      await db.query('UPDATE users SET is_verified = TRUE WHERE id = $1', [id]);
      return id;
    };
    owner = await mk('owner');
    outsider = await mk('outsider');
    // room1 carries a tableConfig (blackCount) so we can prove the blob is excluded.
    room1 = await roomModel.createWithJournal(owner, 'TRASH_Lean One', { blackCount: 3 });
    room2 = await roomModel.createWithJournal(owner, 'TRASH_Lean Two');
    await roomModel.updateRoomPhase(room1.room_code, 'JOURNEY');
  });

  afterAll(async () => {
    try {
      await db.query('DELETE FROM rooms WHERE created_by = ANY($1)', [[owner, outsider]]);
      await db.query('DELETE FROM users WHERE id = ANY($1)', [[owner, outsider]]);
    } catch {
      // ignore
    }
  });

  it('findRoomMetaByCode returns scalars + phase, not the JSONB blobs', async () => {
    const meta = await roomModel.findRoomMetaByCode(room1.room_code);
    expect(meta.room_code).toBe(room1.room_code);
    expect(meta.created_by).toBe(owner);
    expect(meta.phase).toBe('JOURNEY');
    // The large blobs must not be hauled by the lean lookup.
    expect(meta).not.toHaveProperty('current_state');
    expect(meta).not.toHaveProperty('demographic_questions');
  });

  it('findRoomMetaByCode returns null for a missing room', async () => {
    expect(await roomModel.findRoomMetaByCode('JWAY-ZZZZ')).toBeNull();
  });

  it('findMembership returns id + room_role for a member, null otherwise', async () => {
    const m = await roomModel.findMembership(owner, room1.roomId);
    expect(m).toMatchObject({ room_role: 'player' });
    expect(typeof m.id).toBe('number');
    expect(await roomModel.findMembership(outsider, room1.roomId)).toBeNull();
  });

  it('findWatchableRoomCodes returns only the rooms the user belongs to', async () => {
    const codes = await roomModel.findWatchableRoomCodes(owner, [
      room1.room_code,
      room2.room_code,
      'JWAY-XXXX', // not a real room
    ]);
    expect(new Set(codes)).toEqual(new Set([room1.room_code, room2.room_code]));

    // Outsider belongs to neither.
    expect(await roomModel.findWatchableRoomCodes(outsider, [room1.room_code, room2.room_code])).toEqual([]);
    // Empty input short-circuits.
    expect(await roomModel.findWatchableRoomCodes(owner, [])).toEqual([]);
  });

  it('findRoomsByUserId returns member_count and room_role without current_state', async () => {
    const rooms = await roomModel.findRoomsByUserId(owner);
    expect(rooms.length).toBeGreaterThanOrEqual(2);
    const one = rooms.find((r) => r.room_code === room1.room_code);
    expect(one).toBeTruthy();
    expect(one.room_role).toBe('player');
    expect(Number(one.member_count)).toBe(1); // only the owner has a journal in room1
    expect(one).not.toHaveProperty('current_state');
  });
});
