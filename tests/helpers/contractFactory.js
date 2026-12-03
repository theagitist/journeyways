/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Factory and teardown helpers for the database-engine contract tests under
 * tests/contract/. Those tests pin the DB BEHAVIOUR that the planned
 * MySQL to PostgreSQL migration must preserve. They must pass on the current MySQL
 * and must keep passing after the rewrite; a red test means the migration
 * changed an observable behaviour.
 *
 * Unlike the older suites, these helpers do NOT use the global cleanTestUsers()
 * sweep. They create uniquely named rows and tear them down by id, so running
 * the test files in parallel cannot delete another file's in-flight rows.
 * Deleting a user cascades to that user's rooms and journals (FK ON DELETE
 * CASCADE), so dropping the user ids cleans most created rows.
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env') });
process.env.NODE_ENV = 'test';

const db = require('../../src/db.js');
const userModel = require('../../src/models/userModel.js');

const TEST_PASSWORD = 'TRASH_test-password-123!';

/** A collision-resistant suffix for test usernames and emails. */
function uniqueSuffix() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Creates a test user with the standard DELETE_ME_/TEMP_USER_ signature.
 * @param {{ suffix?: string, username?: string, email?: string, password?: string, verified?: boolean }} [opts]
 * @returns {Promise<{ id: number, username: string, email: string, password: string, verification_token: string }>}
 */
async function makeUser(opts = {}) {
  const suffix = opts.suffix || uniqueSuffix();
  const username = opts.username || `TEMP_USER_${suffix}`;
  const email = opts.email || `DELETE_ME_${suffix}@test.journeyways.ca`;
  const password = opts.password || TEST_PASSWORD;
  const { id, verification_token } = await userModel.create({ username, email, password });
  if (opts.verified) {
    await db.query('UPDATE users SET is_verified = TRUE WHERE id = $1', [id]);
    userModel.invalidateUserCache(id);
  }
  return { id, username, email, password, verification_token };
}

/**
 * Best-effort teardown: delete the given user ids (cascades rooms/journals).
 * @param {Array<number|null|undefined>} ids
 */
async function dropUsers(ids) {
  for (const id of ids) {
    if (id == null) continue;
    try {
      await db.query('DELETE FROM users WHERE id = $1', [id]);
      userModel.invalidateUserCache(id);
    } catch {
      // best-effort; never fail teardown
    }
  }
}

/** Build a "YYYY-MM-DD HH:MM:SS" string `daysAhead` days from now (server local). */
function futureDatetime(daysAhead) {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Sleep, used to make ON UPDATE timestamp progression observable (1s resolution). */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { db, uniqueSuffix, makeUser, dropUsers, futureDatetime, sleep, TEST_PASSWORD };
