/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Demographic question configuration for research rooms. The resolved question
 * set (catalog keys + custom free-text questions) is stored on
 * rooms.demographic_questions; see src/config/demographicCatalog.js for the
 * catalog and the resolveQuestions validator. Per (user, room) answers are
 * written at join time by roomModel.joinRoom, not here.
 */
const db = require('../db.js');

/**
 * Persists a research room's demographic question set. Pass null (or an empty
 * resolved set) to clear it. Caller must enforce that the actor is a researcher
 * of the room and that the room is a research room.
 * @param {number} roomId
 * @param {{ catalog: string[], custom: Array<object> }|null} questions
 * @returns {Promise<boolean>} true if the room row was updated
 */
async function saveRoomDemographicConfig(roomId, questions) {
  const value =
    questions && (questions.catalog?.length || questions.custom?.length)
      ? JSON.stringify({ catalog: questions.catalog || [], custom: questions.custom || [] })
      : null;
  const res = await db.query(
    'UPDATE rooms SET demographic_questions = $1 WHERE id = $2',
    [value, roomId]
  );
  return res.rowCount > 0;
}

module.exports = { saveRoomDemographicConfig };
