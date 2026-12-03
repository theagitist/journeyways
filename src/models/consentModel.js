/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Consent model: append-only audit log of policy acceptances.
 * One row per (user, policy, acceptance event). The latest row per
 * (user_id, policy) reflects the version the user has accepted right now;
 * earlier rows are kept as the historical trail. Rows are removed by the
 * users.id FK cascade on hard-delete. Schema: SCHEMA.sql §9.
 */
const db = require('../db.js');

const POLICIES = Object.freeze(['tos', 'privacy']);

function assertPolicy(policy) {
  if (!POLICIES.includes(policy)) {
    throw new Error(`Unknown consent policy: ${policy}`);
  }
}

/**
 * Record a single policy acceptance. Append-only; never updates.
 * @param {{ userId: number, policy: 'tos'|'privacy', version: string, ip?: string|null }} args
 * @returns {Promise<void>}
 */
async function record({ userId, policy, version, ip = null }) {
  assertPolicy(policy);
  await db.query(
    'INSERT INTO consent_events (user_id, policy, version, ip) VALUES ($1, $2, $3, $4)',
    [userId, policy, String(version), ip]
  );
}

/**
 * Record acceptance of both policies in a single statement (atomic). Used at
 * registration. Equivalent to two record() calls but guarantees both rows
 * land together so the requireCurrentConsent middleware never sees a
 * half-consented user.
 * @param {{ userId: number, tosVersion: string, privacyVersion: string, ip?: string|null }} args
 * @returns {Promise<void>}
 */
async function recordRegistration({ userId, tosVersion, privacyVersion, ip = null }) {
  await db.query(
    `INSERT INTO consent_events (user_id, policy, version, ip)
     VALUES ($1, 'tos', $2, $3), ($4, 'privacy', $5, $6)`,
    [userId, String(tosVersion), ip, userId, String(privacyVersion), ip]
  );
}

/**
 * Return the latest accepted version per policy for a user. Missing entries
 * are null. Uses a window-function CTE so ties on accepted_at break on the
 * monotonic id, which matches the "most recent insert" intent unambiguously.
 * @param {number} userId
 * @returns {Promise<{ tos: string|null, privacy: string|null }>}
 */
async function latestVersionsForUser(userId) {
  const { rows } = await db.query(
    `WITH ranked AS (
       SELECT policy, version,
              ROW_NUMBER() OVER (PARTITION BY policy ORDER BY accepted_at DESC, id DESC) AS rn
         FROM consent_events
        WHERE user_id = $1
     )
     SELECT policy, version FROM ranked WHERE rn = 1`,
    [userId]
  );
  const result = { tos: null, privacy: null };
  for (const row of rows) {
    result[row.policy] = row.version;
  }
  return result;
}

module.exports = {
  POLICIES,
  record,
  recordRegistration,
  latestVersionsForUser,
};
