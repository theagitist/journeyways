/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * DB-engine contract: ENUM columns. The migration replaces MySQL ENUMs with
 * native PostgreSQL enum types (decision in the migration note). The contract is
 * that valid values still persist and round-trip, and that an INVALID value is
 * still rejected by the database (MySQL rejects in strict mode; a native PG enum
 * rejects unknown input). If a column were migrated to a bare VARCHAR by mistake
 * the invalid-value rejections below would start passing the bad write and fail.
 *
 * Columns: rooms.purpose, journals.room_role, consent_events.policy,
 * researcher_events.action.
 */
const { db, makeUser, dropUsers } = require('../helpers/contractFactory.js');

const roomModel = require('../../src/models/roomModel.js');

describe('DB contract: enum columns', () => {
  const created = [];

  afterAll(async () => {
    await dropUsers(created);
  });

  it('valid enum values persist via the model (purpose + room_role)', async () => {
    const owner = await makeUser({ verified: true });
    created.push(owner.id);

    const research = await roomModel.createWithJournal(owner.id, 'TRASH_Research', { purpose: 'research' });
    const rRoom = await roomModel.findByRoomCode(research.room_code);
    expect(rRoom.purpose).toBe('research');
    const rJournal = await roomModel.findJournalByUserAndRoom(owner.id, research.roomId);
    expect(rJournal.room_role).toBe('researcher');

    const open = await roomModel.createWithJournal(owner.id, 'TRASH_Open');
    const oRoom = await roomModel.findByRoomCode(open.room_code);
    expect(oRoom.purpose).toBe('open_play');
    const oJournal = await roomModel.findJournalByUserAndRoom(owner.id, open.roomId);
    expect(oJournal.room_role).toBe('player');
  });

  it('a valid raw enum value is accepted (room_role = player)', async () => {
    const owner = await makeUser({ verified: true });
    created.push(owner.id);
    const { roomId } = await roomModel.createWithJournal(owner.id, 'TRASH_EnumOk', { purpose: 'research' });
    const journal = await roomModel.findJournalByUserAndRoom(owner.id, roomId);

    await expect(
      db.query('UPDATE journals SET room_role = $1 WHERE id = $2', ['player', journal.id])
    ).resolves.toBeDefined();
  });

  it('an invalid rooms.purpose is rejected', async () => {
    const owner = await makeUser({ verified: true });
    created.push(owner.id);
    const { roomId } = await roomModel.createWithJournal(owner.id, 'TRASH_BadPurpose');

    await expect(
      db.query('UPDATE rooms SET purpose = $1 WHERE id = $2', ['not_a_purpose', roomId])
    ).rejects.toThrow();
  });

  it('an invalid journals.room_role is rejected', async () => {
    const owner = await makeUser({ verified: true });
    created.push(owner.id);
    const { roomId } = await roomModel.createWithJournal(owner.id, 'TRASH_BadRole');
    const journal = await roomModel.findJournalByUserAndRoom(owner.id, roomId);

    await expect(
      db.query('UPDATE journals SET room_role = $1 WHERE id = $2', ['overlord', journal.id])
    ).rejects.toThrow();
  });

  it('an invalid consent_events.policy is rejected', async () => {
    const u = await makeUser();
    created.push(u.id);

    await expect(
      db.query(
        'INSERT INTO consent_events (user_id, policy, version) VALUES ($1, $2, $3)',
        [u.id, 'not_a_policy', '2026-06-01']
      )
    ).rejects.toThrow();
  });

  it('an invalid researcher_events.action is rejected', async () => {
    const actor = await makeUser({ verified: true });
    created.push(actor.id);
    const { roomId } = await roomModel.createWithJournal(actor.id, 'TRASH_BadAction', { purpose: 'research' });

    await expect(
      db.query(
        'INSERT INTO researcher_events (actor_user_id, room_id, action) VALUES ($1, $2, $3)',
        [actor.id, roomId, 'mind_read']
      )
    ).rejects.toThrow();
  });
});
