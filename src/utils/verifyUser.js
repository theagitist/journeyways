/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * CLI utility: manually verify user accounts (set is_verified = 1, clear verification_token).
 * - No args: list unverified users and prompt for selection.
 * - With args: verify the given emails immediately (e.g. node src/utils/verifyUser.js a@test.com b@test.com).
 */
const path = require('node:path');
const readline = require('node:readline/promises');

const args = process.argv.slice(2);

require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const db = require('../db.js');

const SQL_UNVERIFIED = 'SELECT id, email, username FROM users WHERE is_verified = FALSE ORDER BY created_at ASC';

async function verifyByIds(ids) {
  if (ids.length === 0) return [];
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(',');
  await db.query(
    `UPDATE users SET is_verified = TRUE, verification_token = NULL WHERE id IN (${placeholders})`,
    ids
  );
  return ids;
}

async function verifyByEmails(emails) {
  if (emails.length === 0) return [];
  const placeholders = emails.map((_, i) => `$${i + 1}`).join(',');
  await db.query(
    `UPDATE users SET is_verified = TRUE, verification_token = NULL WHERE email IN (${placeholders})`,
    emails
  );
  const { rows } = await db.query(
    `SELECT id, email FROM users WHERE email IN (${placeholders}) AND is_verified = TRUE`,
    emails
  );
  return rows;
}

async function runParameterMode(emails) {
  const verified = await verifyByEmails(emails);
  verified.forEach((row) => console.log(`Verified: ${row.email} (id ${row.id})`));
  if (verified.length === 0) {
    console.log('No unverified accounts found for the given email(s).');
  } else {
    console.log(`Done. ${verified.length} user(s) verified.`);
  }
}

async function runInteractiveMode() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  const { rows } = await db.query(SQL_UNVERIFIED);
  if (!rows || rows.length === 0) {
    console.log('No unverified accounts found.');
    rl.close();
    return;
  }

  console.log('\nUnverified users:\n');
  rows.forEach((u, i) => {
    console.log(`  ${i + 1}. ${u.email} (${u.username}) [id ${u.id}]`);
  });
  console.log('');

  const answer = await rl.question('Enter number(s) to verify (comma-separated) or "all": ');
  rl.close();

  const trimmed = (answer || '').trim().toLowerCase();
  let idsToVerify = [];
  if (trimmed === 'all') {
    idsToVerify = rows.map((u) => u.id);
  } else {
    const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
    for (const p of parts) {
      const num = parseInt(p, 10);
      if (Number.isNaN(num) || num < 1 || num > rows.length) {
        console.log(`Skipping invalid entry: "${p}"`);
        continue;
      }
      idsToVerify.push(rows[num - 1].id);
    }
  }

  if (idsToVerify.length === 0) {
    console.log('No users selected. Exiting.');
    return;
  }

  await verifyByIds(idsToVerify);
  const verifiedEmails = rows.filter((u) => idsToVerify.includes(u.id)).map((u) => u.email);
  verifiedEmails.forEach((email) => console.log(`Verified: ${email}`));
  console.log(`Done. ${verifiedEmails.length} user(s) verified.`);
}

async function run() {
  try {
    if (args.length > 0) {
      const emails = args.map((a) => (a || '').trim().toLowerCase()).filter(Boolean);
      await runParameterMode(emails);
    } else {
      await runInteractiveMode();
    }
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
