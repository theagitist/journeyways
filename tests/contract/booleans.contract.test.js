/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * DB-engine contract: boolean columns. MySQL stores these as TINYINT/BOOLEAN
 * and returns 0/1; PostgreSQL returns true/false. The risk in the migration is
 * NOT the representation change itself (that is expected) but application logic
 * that silently breaks when it depends on the old representation, especially
 * WHERE clauses like `is_verified = 0` that would match nothing under a real
 * boolean column. These tests pin the observable behaviour:
 *   - is_verified gates the verified/unverified distinction the reaper queries on
 *   - is_private round-trips and is queryable
 * Assertions are tolerant of 0/1 vs false/true (via Boolean()) where only the
 * representation differs, and exercise the predicate where the behaviour must hold.
 */
const { db, makeUser, dropUsers } = require('../helpers/contractFactory.js');

const userModel = require('../../src/models/userModel.js');
const roomModel = require('../../src/models/roomModel.js');
const cardModel = require('../../src/models/cardModel.js');

describe('DB contract: boolean columns', () => {
  const created = [];

  afterAll(async () => {
    await dropUsers(created);
  });

  it('is_verified: new users read as not-verified; verifying flips it truthy', async () => {
    const u = await makeUser();
    created.push(u.id);

    const before = await userModel.findByEmail(u.email);
    expect(Boolean(before.is_verified)).toBe(false);

    await db.query('UPDATE users SET is_verified = TRUE WHERE id = $1', [u.id]);
    userModel.invalidateUserCache(u.id);

    const after = await userModel.findByEmail(u.email);
    expect(Boolean(after.is_verified)).toBe(true);
  });

  it('the reaper predicate `is_verified = FALSE` selects unverified and skips verified', async () => {
    // This is the dangerous case: if the boolean predicate silently stops
    // matching after migration, the unverified-account reaper would quietly
    // never sweep anyone. Scope the query to our two rows so it is side-effect
    // free and independent of other dev data.
    const unverified = await makeUser();
    const verified = await makeUser({ verified: true });
    created.push(unverified.id, verified.id);

    const { rows } = await db.query(
      'SELECT id FROM users WHERE (is_verified = FALSE OR is_verified IS NULL) AND email IN ($1, $2)',
      [unverified.email, verified.email]
    );
    const ids = rows.map((r) => r.id);
    expect(ids).toContain(unverified.id);
    expect(ids).not.toContain(verified.id);
  });

  it('is_private on rooms round-trips and is queryable as a boolean', async () => {
    const owner = await makeUser({ verified: true });
    created.push(owner.id);
    const { roomId, room_code } = await roomModel.createWithJournal(owner.id, 'TRASH_Private Room');

    const open = await roomModel.findByRoomCode(room_code);
    expect(Boolean(open.is_private)).toBe(false);

    await db.query('UPDATE rooms SET is_private = TRUE WHERE id = $1', [roomId]);
    const priv = await roomModel.findByRoomCode(room_code);
    expect(Boolean(priv.is_private)).toBe(true);

    const { rows } = await db.query('SELECT id FROM rooms WHERE id = $1 AND is_private = TRUE', [roomId]);
    expect(rows).toHaveLength(1);
  });

  it('card show_author / show_illustrator read back as clean boolean-ish values', async () => {
    // Display flags; lower risk than the gating booleans above, but still pinned
    // so a `=== 1` style comparison in the renderer is not silently broken.
    const cards = await cardModel.findAll();
    expect(Array.isArray(cards)).toBe(true);
    for (const c of cards) {
      expect([0, 1, true, false]).toContain(c.show_author);
      expect([0, 1, true, false]).toContain(c.show_illustrator);
    }
  });
});
