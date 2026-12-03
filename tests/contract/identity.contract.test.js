/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * DB-engine contract: auto-generated primary keys and "create returns a usable
 * id". This is the single most pervasive code change in the MySQL -> PostgreSQL
 * migration: mysql2 exposes the new row id as `result.insertId`, while pg needs
 * `INSERT ... RETURNING id` then `rows[0].id`. These tests assert, through the
 * model API, that every create path yields a positive id and that the row is
 * immediately findable. If a create path is converted incorrectly the id comes
 * back undefined/NaN and one of these fails loudly.
 */
const { makeUser, dropUsers, futureDatetime, uniqueSuffix } = require('../helpers/contractFactory.js');

const userModel = require('../../src/models/userModel.js');
const roomModel = require('../../src/models/roomModel.js');
const sessionModel = require('../../src/models/sessionModel.js');
const invitationModel = require('../../src/models/invitationModel.js');
const consentModel = require('../../src/models/consentModel.js');
const researcherEventModel = require('../../src/models/researcherEventModel.js');

const isPositiveId = (v) => Number.isInteger(Number(v)) && Number(v) > 0;

describe('DB contract: identity / insertId -> RETURNING', () => {
  const created = [];

  afterAll(async () => {
    await dropUsers(created);
  });

  it('userModel.create returns a positive id and the row is findable', async () => {
    const u = await makeUser();
    created.push(u.id);
    expect(isPositiveId(u.id)).toBe(true);

    const row = await userModel.findById(u.id);
    expect(row).not.toBeNull();
    expect(row.id).toBe(u.id);
    expect(typeof u.verification_token).toBe('string');
    expect(u.verification_token.length).toBeGreaterThan(0);
  });

  it('roomModel.createWithJournal returns a positive roomId + code; room and journal are findable', async () => {
    const owner = await makeUser({ verified: true });
    created.push(owner.id);

    const { roomId, room_code } = await roomModel.createWithJournal(owner.id, 'TRASH_Identity Room');
    expect(isPositiveId(roomId)).toBe(true);
    expect(room_code).toMatch(/^JWAY-[A-Z0-9]{4}$/);

    const room = await roomModel.findByRoomCode(room_code);
    expect(room).not.toBeNull();
    expect(room.id).toBe(roomId);

    const journal = await roomModel.findJournalByUserAndRoom(owner.id, roomId);
    expect(journal).not.toBeNull();
    expect(isPositiveId(journal.id)).toBe(true);
  });

  it('sessionModel.create returns a positive id and lists the session', async () => {
    const owner = await makeUser({ verified: true });
    created.push(owner.id);
    const { roomId } = await roomModel.createWithJournal(owner.id, 'TRASH_Session Room');

    const sessionId = await sessionModel.create({
      roomId,
      scheduledAt: futureDatetime(7),
      title: 'TRASH_Chapter two',
      createdBy: owner.id,
    });
    expect(isPositiveId(sessionId)).toBe(true);

    const upcoming = await sessionModel.listUpcomingForRoom(roomId);
    expect(upcoming.map((s) => s.id)).toContain(sessionId);
  });

  it('invitationModel.invite returns a token and the invitation is findable', async () => {
    const owner = await makeUser({ verified: true });
    created.push(owner.id);
    const { roomId } = await roomModel.createWithJournal(owner.id, 'TRASH_Invite Room');

    const email = `DELETE_ME_invitee-${uniqueSuffix()}@test.journeyways.ca`;
    const result = await invitationModel.invite({ roomId, email, invitedBy: owner.id });
    expect(typeof result.token).toBe('string');
    expect(result.token.length).toBeGreaterThan(0);

    const found = await invitationModel.findByToken(result.token);
    expect(found).not.toBeNull();
    expect(found.room_id).toBe(roomId);
  });

  it('consentModel.recordRegistration persists rows readable by latestVersionsForUser', async () => {
    const u = await makeUser();
    created.push(u.id);

    await consentModel.recordRegistration({
      userId: u.id,
      tosVersion: '2026-06-01',
      privacyVersion: '2026-06-01',
    });

    const latest = await consentModel.latestVersionsForUser(u.id);
    expect(latest.tos).toBe('2026-06-01');
    expect(latest.privacy).toBe('2026-06-01');
  });

  it('researcherEventModel.record persists an event readable by listForRoom', async () => {
    const actor = await makeUser({ verified: true });
    created.push(actor.id);
    const { roomId } = await roomModel.createWithJournal(actor.id, 'TRASH_Audit Room', { purpose: 'research' });

    await researcherEventModel.record({
      actorUserId: actor.id,
      roomId,
      action: 'config_demographics',
      detail: { question_count: 3 },
    });

    const events = await researcherEventModel.listForRoom(roomId);
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events.some((e) => e.action === 'config_demographics')).toBe(true);
  });
});
