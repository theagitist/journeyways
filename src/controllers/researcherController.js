/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Researcher controller: the reading and management surface for research rooms.
 * Every handler runs behind authenticateJWT + requireRoomResearcher, so req.room
 * is a research room and req.user is a researcher of it or a global admin.
 *
 * Reads of player content write an append-only audit row (researcher_events).
 * Tag grant/revoke enforce: target must be a member of this room, and the room
 * creator can never be revoked. Unauthorized or impossible targets return 404
 * (not 403) to avoid signalling membership.
 */
const researcherModel = require('../models/researcherModel.js');
const demographicModel = require('../models/demographicModel.js');
const researcherEventModel = require('../models/researcherEventModel.js');
const demographicCatalog = require('../config/demographicCatalog.js');
const { emitRoleChange } = require('../socket/roomHandler.js');
const { getLocalizedUrl } = require('../utils/url.js');
const { AppError } = require('../utils/appError.js');

function notFound() {
  return new AppError('Not found', 404, { key: 'errors.room_not_found' });
}

function participantsUrl(req) {
  return getLocalizedUrl(`/research/${req.room.room_code}/participants`, req);
}

/**
 * GET /research/:roomCode/participants - member list with role chips and
 * grant/revoke controls. Listing membership is not itself a content read, so it
 * is not audited.
 */
async function listParticipants(req, res) {
  const members = await researcherModel.listRoomMembers(req.room.id);
  res.render('research/participants', {
    room: req.room,
    members,
    currentUserId: req.user.id,
    access: req.researchAccess,
    success: req.query.success || undefined,
  });
}

/**
 * GET /research/:roomCode/participants/:userId - read one member's journal and
 * demographic answers. Writes a read_journal audit row (and read_demographics
 * when demographic answers are present).
 */
async function readParticipant(req, res, next) {
  const targetUserId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(targetUserId)) return next(notFound());

  const journal = await researcherModel.readOneJournalForRoom(targetUserId, req.room.id);
  if (!journal) return next(notFound());

  await researcherEventModel.record({
    actorUserId: req.user.id,
    targetUserId,
    roomId: req.room.id,
    action: 'read_journal',
    ip: req.ip,
  });
  const hasDemographics =
    journal.demographicAnswers &&
    Array.isArray(journal.demographicAnswers.answers) &&
    journal.demographicAnswers.answers.length > 0;
  if (hasDemographics) {
    await researcherEventModel.record({
      actorUserId: req.user.id,
      targetUserId,
      roomId: req.room.id,
      action: 'read_demographics',
      ip: req.ip,
    });
  }

  res.render('research/participant', {
    room: req.room,
    journal,
    catalog: demographicCatalog.CATALOG,
  });
}

/**
 * POST /research/:roomCode/grant/:userId - tag a member as a researcher of this
 * room. Target must already be a member. Granting to a current researcher (or
 * the creator) is a harmless no-op.
 */
async function grantResearcher(req, res, next) {
  const targetUserId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(targetUserId)) return next(notFound());

  const role = await researcherModel.getRoomRole(targetUserId, req.room.id);
  if (role === null) return next(notFound()); // not a member of this room

  if (role !== 'researcher') {
    await researcherModel.setRoomRole(targetUserId, req.room.id, 'researcher');
    await researcherEventModel.record({
      actorUserId: req.user.id,
      targetUserId,
      roomId: req.room.id,
      action: 'grant_researcher',
      ip: req.ip,
    });
    emitRoleChange(req.app.get('io'), req.room.room_code, targetUserId, true);
  }
  res.redirect(`${participantsUrl(req)}?success=granted`);
}

/**
 * POST /research/:roomCode/revoke/:userId - remove the researcher tag from a
 * member. The room creator is permanently a researcher and can never be revoked.
 */
async function revokeResearcher(req, res, next) {
  const targetUserId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(targetUserId)) return next(notFound());

  // The creator can never be untagged.
  if (targetUserId === req.room.created_by) return next(notFound());

  const role = await researcherModel.getRoomRole(targetUserId, req.room.id);
  if (role === null) return next(notFound()); // not a member of this room

  if (role === 'researcher') {
    await researcherModel.setRoomRole(targetUserId, req.room.id, 'player');
    await researcherEventModel.record({
      actorUserId: req.user.id,
      targetUserId,
      roomId: req.room.id,
      action: 'revoke_researcher',
      ip: req.ip,
    });
    emitRoleChange(req.app.get('io'), req.room.room_code, targetUserId, false);
  }
  res.redirect(`${participantsUrl(req)}?success=revoked`);
}

/**
 * GET /research/:roomCode/demographics - configure the room's demographic
 * questions: which catalog questions are enabled, plus custom free-text ones.
 */
async function renderDemographicConfig(req, res) {
  const current = req.room.demographic_questions || { catalog: [], custom: [] };
  // Once anyone has answered, the question set is frozen so it cannot diverge
  // from what earlier participants consented to.
  const locked = await researcherModel.hasDemographicAnswers(req.room.id);
  res.render('research/demographics', {
    room: req.room,
    catalog: demographicCatalog.CATALOG,
    enabledKeys: Array.isArray(current.catalog) ? current.catalog : [],
    custom: Array.isArray(current.custom) ? current.custom : [],
    maxCustom: demographicCatalog.MAX_CUSTOM_QUESTIONS,
    labelMax: demographicCatalog.CUSTOM_LABEL_MAX,
    helpMax: demographicCatalog.CUSTOM_HELP_MAX,
    locked,
    success: req.query.success || undefined,
  });
}

/**
 * POST /research/:roomCode/demographics - save the configured question set.
 * Refuses to change anything once a participant has answered (the lock).
 */
async function saveDemographicConfig(req, res) {
  // Authoritative lock: if any participant has answered, do not modify the set.
  if (await researcherModel.hasDemographicAnswers(req.room.id)) {
    // The page shows the locked banner; no save happens.
    return res.redirect(getLocalizedUrl(`/research/${req.room.room_code}/demographics`, req));
  }
  // Catalog checkboxes post as a single value or an array; normalise to array.
  const rawCatalog = req.body.catalog;
  const enabledKeys = Array.isArray(rawCatalog) ? rawCatalog : rawCatalog ? [rawCatalog] : [];
  // Custom questions post as custom[N][label|help|id] (extended urlencoded).
  const rawCustom = Array.isArray(req.body.custom)
    ? req.body.custom
    : req.body.custom && typeof req.body.custom === 'object'
    ? Object.values(req.body.custom)
    : [];

  const resolved = demographicCatalog.resolveQuestions({ enabledKeys, custom: rawCustom });
  await demographicModel.saveRoomDemographicConfig(req.room.id, resolved);
  await researcherEventModel.record({
    actorUserId: req.user.id,
    roomId: req.room.id,
    action: 'config_demographics',
    detail: { catalog_count: resolved.catalog.length, custom_count: resolved.custom.length },
    ip: req.ip,
  });

  const dest = getLocalizedUrl(`/research/${req.room.room_code}/demographics`, req);
  res.redirect(`${dest}?success=saved`);
}

module.exports = {
  listParticipants,
  readParticipant,
  grantResearcher,
  revokeResearcher,
  renderDemographicConfig,
  saveDemographicConfig,
};
