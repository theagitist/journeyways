/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * CLI utility: manually purge unverified accounts.
 */
const path = require('node:path');
const readline = require('node:readline/promises');

// Extract arguments before loading heavy dependencies
const args = process.argv.slice(2);
const isForceMode = args.includes('--force');

// Load environment and local modules
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const db = require('../db.js');
const { logger } = require('../config/logger.js');

/**
 * Executes the purge routine.
 */
async function run() {
  let exitCode = 0;

  try {
    // 1. Identification Phase
    let sql = 'SELECT id, email, created_at FROM users WHERE is_verified = FALSE';
    if (!isForceMode) {
      sql += " AND created_at < NOW() - INTERVAL '24 hours'";
    }

    const { rows: results } = await db.query(sql);

    if (!results || results.length === 0) {
      const msg = isForceMode
        ? 'No unverified accounts found.'
        : 'No unverified accounts older than 24h found. Use --force to see all.';
      console.log(msg);
      return;
    }

    // 2. Disclosure Phase
    console.log(`Found ${results.length} account(s) to purge${isForceMode ? ' (FORCE MODE)' : ''}:`);
    results.forEach((user) => {
      console.log(`- ${user.email} (Created: ${user.created_at})`);
    });

    // 3. Confirmation Phase
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });

    const prompt = `\nAre you sure you want to delete these ${results.length} account(s)? (y/N): `;
    const answer = (await rl.question(prompt)).trim().toLowerCase();
    rl.close();

    if (answer !== 'y' && answer !== 'yes') {
      console.log('Aborted. No accounts deleted.');
      return;
    }

    // 4. Execution Phase
    const idsToDelete = results.map((u) => u.id);
    const placeholders = idsToDelete.map((_, i) => `$${i + 1}`).join(',');
    const deleteSql = `DELETE FROM users WHERE id IN (${placeholders})`;

    console.log(`Deleting ${idsToDelete.length} account(s)...`);
    await db.query(deleteSql, idsToDelete);

    console.log('Purge complete. Database synchronized.');
  } catch (err) {
    logger.error('Purge unverified failed', { message: err.message });
    console.error('An unexpected error occurred during the purge.');
    exitCode = 1;
  } finally {
    // Ensure the script releases the DB pool before exiting
    try {
      if (db && typeof db.end === 'function') {
        await db.end();
      }
    } catch (closeErr) {
      logger.error('Failed to close database pool', { message: closeErr.message });
    }
    process.exit(exitCode);
  }
}

// Global error handler for the top-level promise
run().catch((err) => {
  console.error('Fatal Error:', err.message);
  process.exit(1);
});
