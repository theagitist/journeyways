/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * CLI utility: set a user's password by email.
 * Usage: node src/utils/resetPassword.js <email> <newPassword>
 * Hashes the new password with argon2 and runs:
 *   UPDATE users SET password_hash = ?, verification_token = NULL WHERE email = ?
 */
const path = require('node:path');

require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const argon2 = require('argon2');
const db = require('../db.js');

async function run() {
  const args = process.argv.slice(2);
  const email = (args[0] || '').trim().toLowerCase();
  const newPassword = args[1];

  if (!email || !newPassword) {
    console.error('Usage: node src/utils/resetPassword.js <email> <newPassword>');
    process.exitCode = 1;
    return;
  }

  try {
    const password_hash = await argon2.hash(newPassword);

    const result = await db.query(
      'UPDATE users SET password_hash = $1, verification_token = NULL WHERE email = $2',
      [password_hash, email]
    );

    if (result.rowCount === 0) {
      console.error(`No user found with email: ${email}`);
      process.exitCode = 1;
      return;
    }

    console.log(`Password updated for ${email}.`);
  } catch (err) {
    console.error('Error:', err.message);
    process.exitCode = 1;
  } finally {
    if (db && typeof db.end === 'function') {
      await db.end();
    }
  }
}

run();
