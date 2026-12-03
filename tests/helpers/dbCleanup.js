/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Clean-slate helpers for DB tests: remove users with the test signature only.
 * Use in beforeAll() to clear stale/leftover data and in afterAll() to remove data from the run.
 * Signature: email LIKE 'DELETE_ME_%@test.journeyways.ca', username LIKE 'TEMP_USER_%'.
 * Even if a test fails midway, the next run's beforeAll() will remove these remnants.
 *
 * @param {import('mysql2/promise').Pool} db - Database pool (e.g. require('../../src/db.js'))
 */
async function cleanTestUsers(db) {
  await db.query(
    "DELETE FROM users WHERE email LIKE 'DELETE_ME_%@test.journeyways.ca' OR username LIKE 'TEMP_USER_%'"
  );
}

module.exports = { cleanTestUsers };
