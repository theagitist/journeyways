/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Inactivity Reaper: scheduled cleanup tasks via node-cron.
 * Runs daily. No PII in logs.
 */
const cron = require('node-cron');
const crypto = require('node:crypto');
const db = require('../db.js');
const userModel = require('../models/userModel.js');
const { logger } = require('../config/logger.js');
const { deleteAvatarDir } = require('../utils/userCleanup.js');
const { validateLanguage } = require('../utils/url.js');
const {
  sendDeletionMidwayEmail,
  sendDeletionWarningEmail,
  sendDeletionCompletedEmail,
} = require('../controllers/emailController.js');

const CRON_SCHEDULE = process.env.CLEANUP_CRON || '0 3 * * *'; // 03:00 daily by default

/**
 * Task A: Delete unverified users created more than 24 hours ago.
 * @param {object} [dbClient] - Optional db client (for testing). Uses default pool if omitted.
 * @returns {Promise<{ deleted: number }>}
 */
async function deleteUnverifiedUsers(dbClient = db) {
  const result = await dbClient.query(
    "DELETE FROM users WHERE is_verified = FALSE AND created_at < NOW() - INTERVAL '24 hours'"
  );
  const deleted = result.rowCount || 0;
  if (deleted > 0) {
    logger.info('Cleanup: removed unverified users', { count: deleted });
    userModel.clearUserCache();
  }
  return { deleted };
}

/**
 * Task B: Delete orphaned accounts (last_login > 6 months ago, zero journal entries).
 * @param {object} [dbClient] - Optional db client (for testing). Uses default pool if omitted.
 * @returns {Promise<{ deleted: number }>}
 */
async function deleteOrphanedAccounts(dbClient = db) {
  // NOT EXISTS is short-circuiting and avoids the GROUP BY / HAVING over the
  // full journals table that the previous LEFT JOIN approach forced. As
  // journals grow this matters: the optimizer can stop at the first matching
  // row per user instead of counting every match.
  const { rows } = await dbClient.query(
    `SELECT u.id FROM users u
     WHERE u.last_login IS NOT NULL
       AND u.last_login < NOW() - INTERVAL '6 months'
       AND NOT EXISTS (SELECT 1 FROM journals j WHERE j.user_id = u.id)`
  );

  if (!rows.length) {
    return { deleted: 0 };
  }

  const ids = rows.map((r) => r.id);
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(',');
  const result = await dbClient.query(
    `DELETE FROM users WHERE id IN (${placeholders})`,
    ids
  );
  const deleted = result.rowCount || 0;
  if (deleted > 0) {
    logger.info('Cleanup: removed orphaned accounts', { count: deleted });
    userModel.clearUserCache();
  }
  return { deleted };
}

/**
 * Helper: returns the user's preferred locale from preferences JSON, defaulting
 * to 'en'. Reaper rows arrive with `preferences` already parsed.
 */
function preferredLng(row) {
  const pref = row && row.preferences;
  const obj = (pref && typeof pref === 'object') ? pref : (pref ? JSON.parse(pref) : {});
  const lng = obj && obj.language;
  return validateLanguage(lng);
}

/**
 * Task C: Send the day-15 midway reminder email to anyone whose grace window
 * is half-spent and who hasn't yet received the reminder. Marks the row's
 * `deletion_midway_sent_at` flag atomically before sending so a second run
 * the same day cannot double-send. Best-effort email delivery: a failed send
 * doesn't roll back the flag (we'd rather miss one email than spam).
 *
 * @param {object} [dbClient] - unused; userModel uses the shared pool. Present
 *   for parity with the other tasks' signature.
 * @returns {Promise<{ sent: number }>}
 */
async function sendDeletionMidwayReminders(_dbClient = db) {
  const rows = await userModel.findDeletionsDueForMidwayEmail();
  if (!rows.length) return { sent: 0 };
  let sent = 0;
  for (const row of rows) {
    const claimed = await userModel.markDeletionEmailSent(row.id, 'midway');
    if (!claimed) continue;
    const lng = preferredLng(row);
    try {
      const result = await sendDeletionMidwayEmail(
        { email: row.email, username: row.username },
        row.deletion_cancel_token,
        row.pending_delete_at,
        { lng }
      );
      if (result && result.error) {
        logger.warn('account_deletion_midway_email_failed', { user_id: row.id, message: result.error.message });
      } else {
        sent += 1;
      }
    } catch (err) {
      logger.warn('account_deletion_midway_email_failed', { user_id: row.id, message: err.message });
    }
  }
  if (sent > 0) logger.info('account_deletion_midway_emails_sent', { count: sent });
  return { sent };
}

/**
 * Task D: Send the day-27 final-warning email (3 days before purge).
 */
async function sendDeletionWarningReminders(_dbClient = db) {
  const rows = await userModel.findDeletionsDueForWarningEmail();
  if (!rows.length) return { sent: 0 };
  let sent = 0;
  for (const row of rows) {
    const claimed = await userModel.markDeletionEmailSent(row.id, 'warning');
    if (!claimed) continue;
    const lng = preferredLng(row);
    try {
      const result = await sendDeletionWarningEmail(
        { email: row.email, username: row.username },
        row.deletion_cancel_token,
        row.pending_delete_at,
        { lng }
      );
      if (result && result.error) {
        logger.warn('account_deletion_warning_email_failed', { user_id: row.id, message: result.error.message });
      } else {
        sent += 1;
      }
    } catch (err) {
      logger.warn('account_deletion_warning_email_failed', { user_id: row.id, message: err.message });
    }
  }
  if (sent > 0) logger.info('account_deletion_warning_emails_sent', { count: sent });
  return { sent };
}

/**
 * Task E: Hard-delete accounts whose 30-day grace has expired. For each: send
 * the completed-deletion email *first* (we still have the address), then
 * remove the avatar dir, then DELETE the row (cascades to rooms + journals).
 *
 * @returns {Promise<{ deleted: number }>}
 */
async function purgeSoftDeletedUsers(_dbClient = db) {
  const rows = await userModel.findDeletionsDueForPurge();
  if (!rows.length) return { deleted: 0 };
  let deleted = 0;
  for (const row of rows) {
    const lng = preferredLng(row);
    try {
      const result = await sendDeletionCompletedEmail({ email: row.email, username: row.username }, { lng });
      if (result && result.error) {
        logger.warn('account_deletion_completed_email_failed', { user_id: row.id, message: result.error.message });
      }
    } catch (err) {
      logger.warn('account_deletion_completed_email_failed', { user_id: row.id, message: err.message });
    }
    await deleteAvatarDir(row.id);
    const ok = await userModel.hardDelete(row.id);
    if (ok) {
      deleted += 1;
      logger.info('account_deletion_purged', { event_id: crypto.randomUUID(), user_id: row.id, source: 'reaper' });
    }
  }
  if (deleted > 0) {
    logger.info('account_deletions_purged_total', { count: deleted });
    userModel.clearUserCache();
  }
  return { deleted };
}

/**
 * Runs all cleanup tasks. Catches errors to avoid crashing the cron. A hard
 * timeout prevents a stuck SELECT (e.g. blocked by a long-held lock) from
 * pinning a pool connection forever and overlapping with the next nightly
 * run.
 */
const CLEANUP_TIMEOUT_MS = 60_000;
async function runCleanup() {
  try {
    const work = Promise.all([
      deleteUnverifiedUsers(),
      deleteOrphanedAccounts(),
      sendDeletionMidwayReminders(),
      sendDeletionWarningReminders(),
      purgeSoftDeletedUsers(),
    ]);
    const guarded = Promise.race([
      work,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error(`Cleanup exceeded ${CLEANUP_TIMEOUT_MS}ms`)),
          CLEANUP_TIMEOUT_MS
        )
      ),
    ]);
    const [taskA, taskB, taskC, taskD, taskE] = await guarded;
    const total = taskA.deleted + taskB.deleted + taskE.deleted + taskC.sent + taskD.sent;
    if (total > 0) {
      logger.info('Cleanup completed', {
        unverified: taskA.deleted,
        orphaned: taskB.deleted,
        deletion_midway_emails: taskC.sent,
        deletion_warning_emails: taskD.sent,
        soft_deleted_purged: taskE.deleted,
      });
    }
  } catch (err) {
    logger.error('Cleanup task failed', { message: err.message, stack: err.stack });
  }
}

/**
 * Schedules the cleanup job. Call once at app startup.
 */
function scheduleCleanup() {
  cron.schedule(CRON_SCHEDULE, runCleanup, {
    scheduled: true,
    timezone: process.env.TZ || 'UTC',
  });
  logger.info('Cleanup task scheduled', { cron: CRON_SCHEDULE });
}

module.exports = {
  scheduleCleanup,
  runCleanup,
  deleteUnverifiedUsers,
  deleteOrphanedAccounts,
  sendDeletionMidwayReminders,
  sendDeletionWarningReminders,
  purgeSoftDeletedUsers,
};

// Manual trigger: node src/tasks/cleanup.js
if (require.main === module) {
  runCleanup()
    .then(() => process.exit(0))
    .catch((err) => {
      logger.error('Reaper failed', { message: err.message, stack: err.stack });
      process.exit(1);
    });
}

