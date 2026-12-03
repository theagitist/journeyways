/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * DB-engine contract: foreign-key actions and CHECK constraints. The migration
 * re-declares every FK and its ON DELETE action in the PostgreSQL schema, where
 * a CASCADE typed as RESTRICT (or a SET NULL typed as CASCADE) would change
 * deletion behaviour. These are also load-bearing for the privacy/deletion
 * pipeline, so they are pinned here:
 *   - deleting a user CASCADEs to their rooms, and a room delete CASCADEs to all
 *     journals in it (including other members' journals)
 *   - researcher_events.target_user_id is ON DELETE SET NULL, so the audit fact
 *     survives (anonymised) when the subject deletes their account
 *   - system_config.CHECK (id = 1) keeps the governance table single-row
 */
const { db, makeUser, dropUsers } = require('../helpers/contractFactory.js');

const userModel = require('../../src/models/userModel.js');
const roomModel = require('../../src/models/roomModel.js');
const researcherEventModel = require('../../src/models/researcherEventModel.js');

describe('DB contract: FK cascade / set null / check', () => {
  const created = [];

  afterAll(async () => {
    await dropUsers(created);
  });

  it('deleting the room owner cascades the room and every journal in it', async () => {
    const owner = await makeUser({ verified: true });
    const member = await makeUser({ verified: true });
    created.push(member.id); // owner is deleted by the test itself

    const { roomId, room_code } = await roomModel.createWithJournal(owner.id, 'TRASH_Cascade Room');
    // A second member journals in the room.
    await db.query(
      'INSERT INTO journals (user_id, room_id, room_role) VALUES ($1, $2, $3)',
      [member.id, roomId, 'player']
    );

    await db.query('DELETE FROM users WHERE id = $1', [owner.id]);

    expect(await roomModel.findByRoomCode(room_code)).toBeNull();
    expect(await roomModel.findJournalByUserAndRoom(member.id, roomId)).toBeNull();
    // The member account itself is untouched.
    expect(await userModel.findById(member.id)).not.toBeNull();
  });

  it('researcher_events.target_user_id is SET NULL when the subject is deleted', async () => {
    const actor = await makeUser({ verified: true });
    const target = await makeUser({ verified: true });
    created.push(actor.id); // actor (and its room + event) cleaned via cascade

    const { roomId } = await roomModel.createWithJournal(actor.id, 'TRASH_Audit Room', { purpose: 'research' });
    await researcherEventModel.record({
      actorUserId: actor.id,
      targetUserId: target.id,
      roomId,
      action: 'read_journal',
      detail: { note: 'pinned by contract test' },
    });

    await db.query('DELETE FROM users WHERE id = $1', [target.id]);

    const events = await researcherEventModel.listForRoom(roomId);
    const evt = events.find((e) => e.action === 'read_journal');
    expect(evt).toBeDefined();
    expect(evt.target_user_id).toBeNull(); // audit fact survives, anonymised
  });

  it('system_config CHECK (id = 1) rejects a second governance row', async () => {
    await expect(
      db.query("INSERT INTO system_config (id, settings) VALUES (2, '{}')")
    ).rejects.toThrow();
  });
});
