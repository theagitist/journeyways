/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * DB-engine contract: unique constraints and upsert. Two high-value migration
 * risks live here:
 *
 *  1. CASE-INSENSITIVE UNIQUENESS. uk_username and uk_email are unique under the
 *     utf8mb4_unicode_ci collation, so usernames/emails differing only in case
 *     collide TODAY on MySQL. userModel.create() does NOT lowercase before
 *     insert (it stores the raw value), so this case-folding is the database's
 *     job. PostgreSQL's default collation is case-sensitive and will NOT
 *     reproduce it, so the migrated schema must add a UNIQUE INDEX on
 *     LOWER(email) / LOWER(username) (or use citext). If that is forgotten,
 *     "Foo@x.com" and "foo@x.com" become two accounts, the exact silent drift
 *     these tests exist to catch.
 *
 *  2. UPSERT. invitationModel.invite() uses INSERT ... ON DUPLICATE KEY UPDATE,
 *     which becomes INSERT ... ON CONFLICT (room_id, email) DO UPDATE in
 *     PostgreSQL. The contract is that re-inviting the same (room, email)
 *     refreshes rather than errors, and leaves exactly one row.
 */
const { makeUser, dropUsers, uniqueSuffix } = require('../helpers/contractFactory.js');

const userModel = require('../../src/models/userModel.js');
const roomModel = require('../../src/models/roomModel.js');
const invitationModel = require('../../src/models/invitationModel.js');

describe('DB contract: unique constraints', () => {
  const created = [];

  afterAll(async () => {
    await dropUsers(created);
  });

  it('rejects a duplicate username (exact match)', async () => {
    const u = await makeUser();
    created.push(u.id);
    await expect(
      userModel.create({
        username: u.username,
        email: `DELETE_ME_dupe-${uniqueSuffix()}@test.journeyways.ca`,
        password: 'TRASH_pw-123!',
      })
    ).rejects.toThrow();
  });

  it('rejects a duplicate email (exact match)', async () => {
    const u = await makeUser();
    created.push(u.id);
    await expect(
      userModel.create({
        username: `TEMP_USER_dupe-${uniqueSuffix()}`,
        email: u.email,
        password: 'TRASH_pw-123!',
      })
    ).rejects.toThrow();
  });

  it('rejects an email differing only in CASE (collation-level uniqueness)', async () => {
    // Postgres must reproduce this with a UNIQUE INDEX on LOWER(email)/citext.
    const suffix = uniqueSuffix();
    const lower = `delete_me_case-${suffix}@test.journeyways.ca`;
    const upper = `DELETE_ME_CASE-${suffix}@TEST.journeyways.ca`;
    const first = await userModel.create({
      username: `TEMP_USER_case-${suffix}`,
      email: lower,
      password: 'TRASH_pw-123!',
    });
    created.push(first.id);

    await expect(
      userModel.create({
        username: `TEMP_USER_case2-${suffix}`,
        email: upper,
        password: 'TRASH_pw-123!',
      })
    ).rejects.toThrow();
  });

  it('rejects a username differing only in CASE (collation-level uniqueness)', async () => {
    const suffix = uniqueSuffix();
    const first = await userModel.create({
      username: `TEMP_USER_NAMECASE-${suffix}`,
      email: `DELETE_ME_namecase-${suffix}@test.journeyways.ca`,
      password: 'TRASH_pw-123!',
    });
    created.push(first.id);

    await expect(
      userModel.create({
        username: `temp_user_namecase-${suffix}`,
        email: `DELETE_ME_namecase2-${suffix}@test.journeyways.ca`,
        password: 'TRASH_pw-123!',
      })
    ).rejects.toThrow();
  });
});

describe('DB contract: upsert (ON DUPLICATE KEY UPDATE -> ON CONFLICT)', () => {
  const created = [];

  afterAll(async () => {
    await dropUsers(created);
  });

  it('re-inviting the same (room, email) refreshes the token without erroring and keeps one row', async () => {
    const owner = await makeUser({ verified: true });
    created.push(owner.id);
    const { roomId } = await roomModel.createWithJournal(owner.id, 'TRASH_Upsert Room');
    const email = `DELETE_ME_upsert-${uniqueSuffix()}@test.journeyways.ca`;

    const first = await invitationModel.invite({ roomId, email, invitedBy: owner.id });
    const second = await invitationModel.invite({ roomId, email, invitedBy: owner.id });

    expect(typeof second.token).toBe('string');
    expect(second.token.length).toBeGreaterThan(0);
    expect(second.token).not.toBe(first.token); // token was refreshed

    const list = await invitationModel.listForRoom(roomId);
    const matches = list.filter((row) => String(row.email).toLowerCase() === email.toLowerCase());
    expect(matches).toHaveLength(1);
  });
});
