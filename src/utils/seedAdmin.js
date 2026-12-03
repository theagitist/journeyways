/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Admin Seeding Utility: Creates an Admin user via interactive prompts.
 * Run: npm run seed:admin
 * Uses node:readline/promise for Email, Username, and Password (hidden) input.
 */
const path = require('node:path');
const readline = require('node:readline/promises');
const { Writable } = require('node:stream');

require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const argon2 = require('argon2');
const db = require('../db.js');
const { logger } = require('../config/logger.js');

// Guard: a stray `npm run seed:admin` against production could mint an
// unauthorized admin. Require an explicit SEED_FORCE=1 acknowledgement when
// NODE_ENV=production. Use bin/manage-users.js for routine prod operations.
if (process.env.NODE_ENV === 'production' && process.env.SEED_FORCE !== '1') {
  console.error('Refusing to run seed:admin with NODE_ENV=production. Set SEED_FORCE=1 to override.');
  process.exit(1);
}

const DEFAULT_PREFERENCES = { language: 'en', accessibility: { highContrast: false } };

/** Mutable stdout: when muted, writes are suppressed (for password input). */
const mutableStdout = new Writable({
  write(chunk, encoding, callback) {
    if (!mutableStdout.muted) {
      process.stdout.write(chunk, encoding);
    }
    callback();
  },
});
mutableStdout.muted = false;

async function promptPassword(rl, promptText) {
  process.stdout.write(promptText);
  mutableStdout.muted = true;
  try {
    return await rl.question('');
  } finally {
    mutableStdout.muted = false;
  }
}

/** Collect email, username, password via interactive prompts. */
async function collectInputInteractive() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: mutableStdout,
    terminal: true,
  });

  const email = (await rl.question('Email: ')).trim().toLowerCase();
  const username = (await rl.question('Username: ')).trim();
  const password = (await promptPassword(rl, 'Password: ')).trim();

  rl.close();
  return { email, username, password };
}

/** Collect email, username, password from piped stdin (one per line). */
function collectInputPiped() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => {
      const lines = chunks.join('').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      resolve({
        email: (lines[0] || '').toLowerCase(),
        username: lines[1] || '',
        password: lines[2] || '',
      });
    });
    process.stdin.on('error', reject);
  });
}

async function run() {
  const isTTY = Boolean(process.stdin.isTTY);
  const { email, username, password } = isTTY
    ? await collectInputInteractive()
    : await collectInputPiped();

  let exitCode = 0;
  try {
    if (!email || !username || !password) {
      console.error('Email, username, and password are required.');
      exitCode = 1;
      return;
    }

    const { rows: existing } = await db.query(
      'SELECT id FROM users WHERE LOWER(email) = $1 OR username = $2',
      [email, username]
    );
    if (existing.length > 0) {
      console.error('User already exists, no changes made.');
      exitCode = 1;
      return;
    }

    const password_hash = await argon2.hash(password);

    await db.query(
      `INSERT INTO users (username, email, password_hash, is_verified, preferences, role)
       VALUES ($1, $2, $3, TRUE, $4, 'admin')`,
      [username, email, password_hash, JSON.stringify(DEFAULT_PREFERENCES)]
    );

    console.log(`Admin user [${username}] created successfully.`);
  } catch (err) {
    logger.error('Seed admin failed', { message: err.message, stack: err.stack });
    console.error('An error occurred. Please try again.');
    exitCode = 1;
  } finally {
    try {
      await db.end();
    } catch (closeErr) {
      logger.error('Failed to close database pool', { message: closeErr.message });
    }
    process.exit(exitCode);
  }
}

run().catch((err) => {
  logger.error('Seed admin failed', { message: err.message, stack: err.stack });
  console.error('An error occurred. Please try again.');
  process.exit(1);
});
