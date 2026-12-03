/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * System controller: status (JSON and HTML). Minimal, pluralistic aesthetic.
 */
const db = require('../db.js');
const { APP_VERSION } = require('../utils/version.js');
const { getSystemStatus, getStatusPageErrorData } = require('../utils/statusChecker.js');
const { logger } = require('../config/logger.js');

/**
 * GET /api/status. JSON health: db.checkConnection() and app version.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
async function getStatus(req, res) {
  // Monitoring probes can poll this every few seconds; let them share a cached
  // response instead of hitting PostgreSQL on every hit. 10s is short enough that a
  // real outage still surfaces within a page refresh.
  res.set('Cache-Control', 'public, max-age=10');
  try {
    const dbResult = await db.checkConnection();
    res.json({
      ok: dbResult.ok,
      database: dbResult,
      version: APP_VERSION,
    });
  } catch (err) {
    logger.error('Status API check failed', { message: err.message });
    res.status(500).json({
      ok: false,
      database: { ok: false, message: err.message || 'Connection failed' },
      version: APP_VERSION,
    });
  }
}

/**
 * GET /status. HTML status page (existing behaviour).
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
async function getStatusPage(req, res) {
  try {
    const { page } = await getSystemStatus({ version: APP_VERSION });
    res.render('status', page);
  } catch (err) {
    logger.error('Status page check failed', { stack: err.stack });
    res.status(500).render(
      'status',
      getStatusPageErrorData(APP_VERSION, process.env.NODE_ENV != null ? process.env.NODE_ENV : 'development')
    );
  }
}

module.exports = {
  getStatus,
  getStatusPage,
};
