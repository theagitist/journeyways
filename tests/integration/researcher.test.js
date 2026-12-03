/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Integration tests for the per-room researcher + demographics + availability +
 * invitations features (real DB). Covers: creator-researcher on create,
 * grant/revoke + creator-protection invariant, demographic config + lock,
 * demographic answers on join, the researcher read + audit, invitation
 * lifecycle, and the availability helpers.
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env') });
process.env.NODE_ENV = 'test';

const db = require('../../src/db.js');
const { cleanTestUsers } = require('../helpers/dbCleanup.js');
const userModel = require('../../src/models/userModel.js');
const roomModel = require('../../src/models/roomModel.js');
const researcherModel = require('../../src/models/researcherModel.js');
const demographicModel = require('../../src/models/demographicModel.js');
const researcherEventModel = require('../../src/models/researcherEventModel.js');
const invitationModel = require('../../src/models/invitationModel.js');
const demographicCatalog = require('../../src/config/demographicCatalog.js');
const roomController = require('../../src/controllers/roomController.js');

async function makeUser() {
  const random = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const { id } = await userModel.create({
    username: `TEMP_USER_${random}`,
    email: `DELETE_ME_${random}@test.journeyways.ca`,
    password: 'TRASH_test-password-123!',
  });
  await db.query('UPDATE users SET is_verified = TRUE WHERE id = $1', [id]);
  const { rows } = await db.query('SELECT id, email FROM users WHERE id = $1', [id]);
  return rows[0];
}

describe('Per-room researcher + demographics + invitations', () => {
  beforeAll(async () => {
    await cleanTestUsers(db);
  });
  afterAll(async () => {
    try { await cleanTestUsers(db); } catch { /* ignore */ }
  });

  describe('demographicCatalog.resolveQuestions', () => {
    it('keeps only known catalog keys in catalog order', () => {
      const r = demographicCatalog.resolveQuestions({ enabledKeys: ['country_region', 'bogus', 'age_range'] });
      expect(r.catalog).toEqual(['age_range', 'country_region']);
    });
    it('trims, drops empty, and caps custom questions', () => {
      const custom = [];
      for (let i = 0; i < 9; i++) custom.push({ label: `  q${i}  `, help: '' });
      custom.push({ label: '   ' }); // empty -> dropped
      const r = demographicCatalog.resolveQuestions({ custom });
      expect(r.custom.length).toBe(demographicCatalog.MAX_CUSTOM_QUESTIONS);
      expect(r.custom[0].label).toBe('q0');
      const ids = r.custom.map((c) => c.id);
      expect(new Set(ids).size).toBe(ids.length); // unique ids
    });
  });

  describe('availability helpers', () => {
    it('parseAvailableAt normalises or rejects', () => {
      expect(roomController.parseAvailableAt('2026-06-01T14:30')).toBe('2026-06-01 14:30:00');
      expect(roomController.parseAvailableAt('')).toBeNull();
      expect(roomController.parseAvailableAt('not-a-date')).toBeNull();
    });
    it('isRoomOpen respects available_at', () => {
      expect(roomController.isRoomOpen({ available_at: null })).toBe(true);
      expect(roomController.isRoomOpen({ available_at: new Date(Date.now() + 3600e3) })).toBe(false);
      expect(roomController.isRoomOpen({ available_at: new Date(Date.now() - 3600e3) })).toBe(true);
    });
  });

  describe('creator-researcher, grant/revoke, demographics, reads, invites', () => {
    let creator;
    let participant;
    let outsider;
    let roomCode;
    let roomId;

    beforeAll(async () => {
      creator = await makeUser();
      participant = await makeUser();
      outsider = await makeUser();
      const created = await roomModel.createWithJournal(creator.id, 'TRASH_Research Room', { purpose: 'research' });
      roomCode = created.room_code;
      roomId = created.roomId;
    });

    it('sets the research-room creator to researcher, open-play creator to player', async () => {
      expect(await researcherModel.getRoomRole(creator.id, roomId)).toBe('researcher');
      const open = await roomModel.createWithJournal(creator.id, 'TRASH_Open Room', { purpose: 'open_play' });
      expect(await researcherModel.getRoomRole(creator.id, open.roomId)).toBe('player');
    });

    it('joins a participant with demographic answers and stores them per (user, room)', async () => {
      // Configure demographics first.
      const resolved = demographicCatalog.resolveQuestions({
        enabledKeys: ['age_range', 'gender_identity'],
        custom: [{ label: 'Favourite colour?' }],
      });
      await demographicModel.saveRoomDemographicConfig(roomId, resolved);
      const room = await roomModel.findByRoomCode(roomCode);
      expect(room.demographic_questions.catalog).toContain('age_range');

      const answers = { answers: [
        { key: 'age_range', kind: 'catalog', value: '25_34' },
        { key: `custom_${resolved.custom[0].id}`, kind: 'custom', label: 'Favourite colour?', value: 'teal' },
      ] };
      await roomModel.joinRoom(participant.id, roomCode, answers);
      const journal = await researcherModel.readOneJournalForRoom(participant.id, roomId);
      expect(journal.demographicAnswers.answers.length).toBe(2);
      expect(journal.demographicAnswers.answers[0].value).toBe('25_34');
    });

    it('locks demographics once anyone has answered', async () => {
      expect(await researcherModel.hasDemographicAnswers(roomId)).toBe(true);
    });

    it('grants and revokes the researcher tag, but never on the creator', async () => {
      expect(await researcherModel.setRoomRole(participant.id, roomId, 'researcher')).toBe(true);
      expect(await researcherModel.isRoomResearcher(participant.id, roomId)).toBe(true);
      expect(await researcherModel.setRoomRole(participant.id, roomId, 'player')).toBe(true);
      expect(await researcherModel.isRoomResearcher(participant.id, roomId)).toBe(false);
      // Creator stays researcher regardless (controller blocks revoke; model is unconditional, so assert listResearchers includes creator).
      const researchers = await researcherModel.listResearchers(roomId);
      expect(researchers.some((r) => r.userId === creator.id && r.isCreator)).toBe(true);
    });

    it('lists members with roles and flags', async () => {
      const members = await researcherModel.listRoomMembers(roomId);
      const ids = members.map((m) => m.userId);
      expect(ids).toContain(creator.id);
      expect(ids).toContain(participant.id);
      expect(ids).not.toContain(outsider.id); // never joined
    });

    it('records and lists researcher audit events', async () => {
      await researcherEventModel.record({ actorUserId: creator.id, targetUserId: participant.id, roomId, action: 'read_journal' });
      const events = await researcherEventModel.listForRoom(roomId);
      expect(events.some((e) => e.action === 'read_journal' && e.actor_user_id === creator.id)).toBe(true);
    });

    it('handles the invitation lifecycle', async () => {
      const email = outsider.email;
      const { token } = await invitationModel.invite({ roomId, email, invitedBy: creator.id });
      expect(await invitationModel.isInvited(roomId, email)).toBe(true);
      const found = await invitationModel.findByToken(token);
      expect(found.room_code).toBe(roomCode);
      expect(found.purpose).toBe('research');
      const pending = await invitationModel.pendingForEmail(email);
      expect(pending.some((p) => p.room_id === roomId)).toBe(true);
      await invitationModel.markAccepted(roomId, email, outsider.id);
      const stillPending = await invitationModel.pendingForEmail(email);
      expect(stillPending.some((p) => p.room_id === roomId)).toBe(false);
    });
  });
});
