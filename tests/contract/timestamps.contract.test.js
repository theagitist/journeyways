/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * DB-engine contract: ON UPDATE CURRENT_TIMESTAMP. MySQL auto-bumps these
 * columns on any row UPDATE. PostgreSQL has no equivalent, so the migration must
 * add a shared set_updated_at() trigger function plus a per-table trigger. The
 * easiest thing to forget in that translation is wiring the trigger to a table,
 * which would silently freeze the column. These tests exercise the columns that
 * the application updates WITHOUT writing the timestamp itself, so they fail if
 * the trigger is missing:
 *   - journals.updated_at  (updateCharacterData writes character_data only)
 *   - card_sets.updated_at (a throwaway non-canonical set, updated by name only)
 *
 * The five ON UPDATE columns the migration must cover: card_sets.updated_at,
 * tile_sets.updated_at, rooms.last_activity, journals.updated_at,
 * system_config.updated_at. rooms.last_activity is additionally written
 * explicitly by the model, so it is covered end-to-end below as a bonus.
 */
const { db, makeUser, dropUsers, uniqueSuffix, sleep } = require('../helpers/contractFactory.js');

const roomModel = require('../../src/models/roomModel.js');
const userModel = require('../../src/models/userModel.js');

const ms = (v) => new Date(v).getTime();

describe('DB contract: ON UPDATE CURRENT_TIMESTAMP', () => {
  const created = [];

  afterAll(async () => {
    await dropUsers(created);
  });

  it('journals.updated_at auto-advances when only character_data is written', async () => {
    const owner = await makeUser({ verified: true });
    created.push(owner.id);
    const { roomId } = await roomModel.createWithJournal(owner.id, 'TRASH_TS Journal');

    const before = await roomModel.findJournalByUserAndRoom(owner.id, roomId);
    await sleep(1100); // TIMESTAMP has 1s resolution; make the bump observable
    await roomModel.updateCharacterData(owner.id, roomId, { who: 'tick' });
    const after = await roomModel.findJournalByUserAndRoom(owner.id, roomId);

    expect(ms(after.updated_at)).toBeGreaterThan(ms(before.updated_at));
  });

  it('card_sets.updated_at auto-advances when a non-key column is updated', async () => {
    const slug = `TRASH_set_${uniqueSuffix()}`;
    const { rows: insRows } = await db.query('INSERT INTO card_sets (slug, name) VALUES ($1, $2) RETURNING id', [slug, 'TRASH set']);
    const setId = insRows[0].id;
    try {
      const { rows: beforeRows } = await db.query('SELECT updated_at FROM card_sets WHERE id = $1', [setId]);
      const beforeRow = beforeRows[0];
      await sleep(1100);
      await db.query('UPDATE card_sets SET name = $1 WHERE id = $2', ['TRASH set renamed', setId]);
      const { rows: afterRows } = await db.query('SELECT updated_at FROM card_sets WHERE id = $1', [setId]);
      const afterRow = afterRows[0];

      expect(ms(afterRow.updated_at)).toBeGreaterThan(ms(beforeRow.updated_at));
    } finally {
      await db.query('DELETE FROM card_sets WHERE id = $1', [setId]);
    }
  });

  it('rooms.last_activity advances when room state is updated (end-to-end)', async () => {
    const owner = await makeUser({ verified: true });
    created.push(owner.id);
    const { roomId, room_code } = await roomModel.createWithJournal(owner.id, 'TRASH_TS Room');

    const { rows: beforeRows } = await db.query('SELECT last_activity FROM rooms WHERE id = $1', [roomId]);
    const before = beforeRows[0];
    await sleep(1100);
    await roomModel.updateRoomPhase(room_code, 'JOURNEY');
    const { rows: afterRows } = await db.query('SELECT last_activity FROM rooms WHERE id = $1', [roomId]);
    const after = afterRows[0];

    expect(ms(after.last_activity)).toBeGreaterThan(ms(before.last_activity));
  });

  it('created_at defaults to roughly now for a new user', async () => {
    const u = await makeUser();
    created.push(u.id);
    const row = await userModel.findById(u.id);
    expect(row.created_at).toBeTruthy();
    // Compare against the DB clock read through the same driver, so the check is
    // independent of driver/session timezone interpretation (a raw Date.now()
    // comparison would see the connection-vs-process timezone offset).
    const { rows: nowRows } = await db.query('SELECT NOW() AS db_now');
    const dbNow = nowRows[0].db_now;
    const drift = Math.abs(ms(dbNow) - ms(row.created_at));
    expect(drift).toBeLessThan(5 * 60 * 1000); // within 5 minutes
  });
});
