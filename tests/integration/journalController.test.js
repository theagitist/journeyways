/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Character Origins journal controller tests (Vitest, real DB):
 * exercises updateOrigins with mocked req/res against live journals table.
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env') });
process.env.NODE_ENV = 'test';

const db = require('../../src/db.js');
const { cleanTestUsers } = require('../helpers/dbCleanup.js');
const roomModel = require('../../src/models/roomModel.js');
const userModel = require('../../src/models/userModel.js');
const journalController = require('../../src/controllers/journalController.js');

describe('Journal Controller: updateOrigins', () => {
  let dummyUserId;
  let roomId;
  const roomCode = 'JWAY-X8Z2';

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
    const { roomId: rid } = await roomModel.createWithJournal(dummyUserId, 'TRASH_Journal Test Room');
    roomId = rid;
    await db.query('UPDATE rooms SET room_code = $1 WHERE id = $2', [roomCode, roomId]);
  });

  afterEach(async () => {
    if (dummyUserId) {
      await db.query('DELETE FROM journals WHERE user_id = $1', [dummyUserId]);
      await db.query('DELETE FROM rooms WHERE created_by = $1', [dummyUserId]);
      await db.query('DELETE FROM users WHERE id = $1', [dummyUserId]);
      dummyUserId = null;
    }
  });

  async function callUpdateOrigins(body) {
    const req = {
      user: { id: dummyUserId },
      params: { roomCode },
      body,
    };
    const res = {
      status: function (code) {
        this._status = code;
        return this;
      },
      json: function (data) {
        this._json = data;
      },
    };
    res.status = res.status.bind(res);
    res.json = res.json.bind(res);
    await journalController.updateOrigins(req, res);
    return { req, res };
  }

  async function callEntry(fn, body, entryId) {
    const res = {
      status(code) { this._status = code; return this; },
      json(data) { this._json = data; },
    };
    await journalController[fn]({ user: { id: dummyUserId }, params: { roomCode, entryId }, body }, res);
    return res;
  }

  it('adds, edits and deletes journal entries, oldest first', async () => {
    const a = await callEntry('addEntry', { text: '  First day.  ' });
    expect(a._json.ok).toBe(true);
    const b = await callEntry('addEntry', { text: 'Second day.' });
    expect(b._json.entries.map((e) => e.text)).toEqual(['First day.', 'Second day.']);
    const [first, second] = b._json.entries;
    expect(first.id).toBeTruthy();
    expect(first.timestamp).toBeTruthy();

    const c = await callEntry('editEntry', { text: 'First day, rewritten.' }, first.id);
    expect(c._json.entries.map((e) => e.text)).toEqual(['First day, rewritten.', 'Second day.']);
    expect(c._json.entries[0].edited).toBeTruthy();
    expect(c._json.entries[1].edited).toBeUndefined();

    const d = await callEntry('deleteEntry', {}, first.id);
    expect(d._json.entries.map((e) => e.id)).toEqual([second.id]);

    expect((await callEntry('addEntry', { text: '   ' }))._status).toBe(400);
    expect((await callEntry('editEntry', { text: 'x' }, 'no-such-id'))._status).toBe(404);
    expect((await callEntry('deleteEntry', {}, 'no-such-id'))._status).toBe(404);

    const { rows } = await db.query('SELECT story_entries FROM journals WHERE user_id = $1 AND room_id = $2', [dummyUserId, roomId]);
    expect(rows[0].story_entries).toHaveLength(1);
  });

  it('should accept partial update (one field) and return 200', async () => {
    const { res } = await callUpdateOrigins({ my_name: 'Test Character' });

    expect(res._json).toMatchObject({ ok: true });
    const { rows } = await db.query('SELECT character_data FROM journals WHERE user_id = $1 AND room_id = $2', [dummyUserId, roomId]);
    const raw = rows[0].character_data;
    const data = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
    expect(data.my_name).toBe('Test Character');
  });

  it('should merge partial updates without overwriting other keys', async () => {
    await callUpdateOrigins({ my_name: 'Existing', where_from: 'Somewhere' });
    const { res } = await callUpdateOrigins({ where_now: 'Here now' });

    expect(res._json).toMatchObject({ ok: true });
    const { rows } = await db.query('SELECT character_data FROM journals WHERE user_id = $1 AND room_id = $2', [dummyUserId, roomId]);
    const raw = rows[0].character_data;
    const data = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
    expect(data.my_name).toBe('Existing');
    expect(data.where_from).toBe('Somewhere');
    expect(data.where_now).toBe('Here now');
  });

  it('should return 400 when journal_state is journal and my_name is empty', async () => {
    const { res } = await callUpdateOrigins({ journal_state: 'journal' });

    expect(res._status).toBe(400);
    expect(res._json).toMatchObject({ ok: false, error: 'name_required' });
  });

  it('should return 400 when journal_state is journal and my_name is only whitespace', async () => {
    const { res } = await callUpdateOrigins({ journal_state: 'journal', my_name: '   ' });

    expect(res._status).toBe(400);
    expect(res._json).toMatchObject({ ok: false, error: 'name_required' });
  });

  it('should return 200 when journal_state is journal and my_name is provided', async () => {
    const { res } = await callUpdateOrigins({ journal_state: 'journal', my_name: 'Hero' });

    expect(res._json).toMatchObject({ ok: true });
    const { rows } = await db.query('SELECT character_data FROM journals WHERE user_id = $1 AND room_id = $2', [dummyUserId, roomId]);
    const raw = rows[0].character_data;
    const data = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
    expect(data.journal_state).toBe('journal');
    expect(data.my_name).toBe('Hero');
  });

  it('should return 404 when room does not exist', async () => {
    const req = {
      user: { id: dummyUserId },
      params: { roomCode: 'JWAY-XXXX' },
      body: { my_name: 'Test' },
    };
    const res2 = { status: function (c) { this._status = c; return this; }, json: function (d) { this._json = d; } };
    res2.status = res2.status.bind(res2);
    res2.json = res2.json.bind(res2);
    await journalController.updateOrigins(req, res2);

    expect(res2._status).toBe(404);
    expect(res2._json).toMatchObject({ ok: false, error: 'Room not found' });
  });
});
