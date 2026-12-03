#!/usr/bin/env node
/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * CLI utility for user management. Supports creating users via:
 *   npm run user:create -- --username "name" --email "a@b.com" --password "Secret123!"
 *
 * Uses argon2 for hashing (same as register flow) and the same password policy
 * as register_form.ejs.
 */
const path = require('node:path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { program } = require('commander');
const argon2 = require('argon2');

const userModel = require('../src/models/userModel.js');
const db = require('../src/db.js');
const { logger } = require('../src/config/logger.js');
// Account-input rules are the single source in src/utils/validators.js, shared
// with the register flow (authController) and the admin create-user form.
const {
  USERNAME_MIN, USERNAME_MAX, meetsPasswordPolicy, isValidEmail, isValidUsername,
} = require('../src/utils/validators.js');

const DEFAULT_PREFERENCES = { language: 'en', accessibility: { highContrast: false } };

async function createUser(opts) {
  const username = (opts.username || '').trim();
  const email = (opts.email || '').trim().toLowerCase();
  const password = opts.password;
  const role = (opts.role || 'user').toLowerCase();
  const verified = opts.verified !== false;

  if (!isValidUsername(username)) {
    console.error(`Username must be ${USERNAME_MIN}-${USERNAME_MAX} characters.`);
    process.exitCode = 1;
    return;
  }

  if (!isValidEmail(email)) {
    console.error('Invalid email format.');
    process.exitCode = 1;
    return;
  }

  if (!meetsPasswordPolicy(password)) {
    console.error(
      'Password must be at least 10 characters with uppercase, lowercase, digit, and symbol.'
    );
    process.exitCode = 1;
    return;
  }

  const validRoles = ['user', 'admin'];
  if (!validRoles.includes(role)) {
    console.error(`Role must be one of: ${validRoles.join(', ')}`);
    process.exitCode = 1;
    return;
  }

  const existingEmail = await userModel.findByEmail(email);
  if (existingEmail) {
    console.error('Email already exists.');
    process.exitCode = 1;
    return;
  }

  const existingUsername = await userModel.findByUsername(username);
  if (existingUsername) {
    console.error('Username already exists.');
    process.exitCode = 1;
    return;
  }

  const password_hash = await argon2.hash(password, {
    type: argon2.argon2id,
    timeCost: 2,
    memoryCost: 19456,
  });

  const { rows } = await db.query(
    `INSERT INTO users (username, email, password_hash, is_verified, preferences, role)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [username, email, password_hash, verified, JSON.stringify(DEFAULT_PREFERENCES), role]
  );

  console.log(`User created successfully. ID: ${rows[0].id}`);
}

program
  .name('manage-users')
  .description('CLI for user management');

program
  .command('create')
  .description('Create a new user')
  .requiredOption('--username <string>', 'username (2-50 chars)')
  .requiredOption('--email <string>', 'email address')
  .requiredOption('--password <string>', 'password (10+ chars, uppercase, lowercase, digit, symbol)')
  .option('--role <string>', 'role: user or admin', 'user')
  .option('--no-verified', 'create user as unverified (default: verified)')
  .action(async (opts) => {
    let exitCode = 0;
    try {
      await createUser({
        username: opts.username,
        email: opts.email,
        password: opts.password,
        role: opts.role,
        verified: opts.verified !== false,
      });
    } catch (err) {
      logger.error('manage-users create failed', { message: err.message, stack: err.stack });
      console.error('An error occurred:', err.message);
      exitCode = 1;
    } finally {
      try {
        await db.end();
      } catch (closeErr) {
        logger.error('Failed to close database pool', { message: closeErr.message });
      }
      process.exit(exitCode);
    }
  });

program.parse();
