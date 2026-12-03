/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * PostgreSQL connection pool using node-postgres (pg).
 * Reads from .env: DB_HOST, DB_USER, DB_PASSWORD, DB_NAME, DB_PORT (optional,
 * default 5432). For the managed cutover set DB_SSL=require (and optionally
 * DB_SSL_CA to a CA path); the local build runs plain on localhost.
 *
 * All query sites use pool.query(text, params) with positional $1,$2 placeholders
 * and read result.rows / result.rowCount. INSERTs that need the new id use
 * `INSERT ... RETURNING id`.
 */
require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const { Pool } = require('pg');
const { logger } = require('./config/logger.js');

const CONNECTION_LIMIT = 10; // Optimized for a solo droplet, mirrors the old pool size

// TLS: off for the local-Postgres build; the managed cutover sets DB_SSL=require.
// With DB_SSL_CA we validate the chain against the managed CA but skip hostname
// verification (verify-ca, not verify-full): a managed cluster's private-endpoint
// host may not match the cluster certificate CN, so an identity check would
// reject an otherwise trusted connection.
let ssl = false;
if (process.env.DB_SSL === 'require') {
  ssl = { rejectUnauthorized: true };
  if (process.env.DB_SSL_CA) {
    ssl = {
      ca: fs.readFileSync(process.env.DB_SSL_CA),
      rejectUnauthorized: true,
      checkServerIdentity: () => undefined,
    };
  }
}

// The session timezone is pinned to the process timezone so that `timestamp
// without time zone` columns behave exactly as they did under mysql2 (naive,
// server-local): CURRENT_TIMESTAMP, user-entered datetime strings, and JS Date
// params all agree. See the migration note's timezone caveat. statement_timeout
// caps a slow query so it cannot pin a pool connection (replaces MySQL's SET
// SESSION MAX_EXECUTION_TIME). Both are passed via the startup `options` so they
// apply before the first query, with no per-connection round trip.
const SESSION_TZ = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const pool = new Pool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  port: parseInt(process.env.DB_PORT || '5432', 10),
  max: CONNECTION_LIMIT,
  ssl,
  // Fail fast instead of hanging forever when the pool is exhausted or the DB is
  // unreachable; pairs with the per-query statement_timeout below.
  connectionTimeoutMillis: 10000,
  options: `-c statement_timeout=30000 -c timezone=${SESSION_TZ}`,
});

pool.on('error', (err) => {
  // Idle-client errors surface here; log rather than crash the process.
  logger.error('Postgres pool error', { message: err.message });
});

/**
 * Health check for the status endpoint. Verifies connectivity and DB selection.
 * @returns {Promise<{ ok: boolean, message: string }>}
 */
async function checkConnection() {
  try {
    const { rows } = await pool.query('SELECT current_database() AS db');
    const expectedDb = process.env.DB_NAME;
    if (expectedDb && rows[0] && rows[0].db !== expectedDb) {
      return { ok: false, message: 'Database not found or not selected' };
    }
    return { ok: true, message: 'Connected' };
  } catch (err) {
    logger.error('Database health check failed', { message: err.message });
    return { ok: false, message: err.message || 'Connection failed' };
  }
}

/**
 * Initialize the pool: connection check. Call once at startup. The Express
 * session table is created by connect-pg-simple (createTableIfMissing), so there
 * is no longer a sessions-index bootstrap here.
 * @returns {Promise<void>}
 */
async function init() {
  await pool.checkConnection();
}

pool.checkConnection = checkConnection;
pool.init = init;

/**
 * Closes the Postgres pool. Idempotent: a second call resolves immediately.
 * Does NOT call process.exit; the caller (server.js) orchestrates shutdown order.
 * @returns {Promise<void>}
 */
let shuttingDown = false;
async function closePool() {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('Closing Postgres pool...');
  try {
    await pool.end();
    logger.info('Postgres pool closed.');
  } catch (err) {
    logger.error('Error closing Postgres pool', { message: err.message });
    throw err;
  }
}

pool.closePool = closePool;

module.exports = pool;
