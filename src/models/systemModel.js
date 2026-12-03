/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * System governance: single-row system_config (id = 1) with JSON settings.
 */
const db = require('../db.js');

/**
 * Fetches the global system settings (single row id = 1).
 * @returns {Promise<{ allow_registration?: boolean }|null>} Parsed settings or null if row missing
 */
async function getSettings() {
  const { rows } = await db.query('SELECT settings FROM system_config WHERE id = 1');
  if (!rows.length) return null;
  // jsonb arrives already parsed from node-postgres.
  return rows[0].settings ?? {};
}

/**
 * Updates the allow_registration flag in system_config.
 * @param {boolean} isEnabled - Whether public registration is allowed
 * @returns {Promise<void>}
 */
async function updateRegistrationStatus(isEnabled) {
  // Merge only the one flag server-side; other settings keys are preserved.
  await db.query(
    "UPDATE system_config SET settings = coalesce(settings, '{}'::jsonb) || $1::jsonb WHERE id = 1",
    [JSON.stringify({ allow_registration: !!isEnabled })]
  );
}

module.exports = {
  getSettings,
  updateRegistrationStatus,
};
