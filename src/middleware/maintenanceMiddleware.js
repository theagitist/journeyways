/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Maintenance mode: redirects game-related routes to /maintenance when DB or volume
 * is down (or MAINTENANCE_MODE=true). Status and landing routes are excluded.
 * Caches the check for 30 seconds to avoid hitting the DB on every request.
 */
const { getMaintenanceStatus } = require('../utils/statusChecker.js');
const { logger } = require('../config/logger.js');

const CACHE_MS = 30 * 1000;
let cached = { ok: null, at: 0 };

function isGameRoute(path) {
  if (path === '/status' || path === '/api/status' || path === '/maintenance') return false;
  if (path === '/' || path.indexOf('/auth') === 0 || path.indexOf('/play') === 0) return true;
  if (path.indexOf('/api') === 0 && path !== '/api/status') return true;
  return false;
}

/**
 * Middleware: for game routes (/auth, /play, /api except /api/status), runs a lightweight
 * health check (DB + volume). If unhealthy or MAINTENANCE_MODE=true, redirects to /maintenance
 * and logs. Caches result for 30 seconds.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
async function maintenanceMode(req, res, next) {
  if (!isGameRoute(req.path)) return next();

  const now = Date.now();
  let ok = cached.ok;
  let reason = cached.reason;

  if (cached.at && now - cached.at < CACHE_MS && ok !== null) {
    if (!ok) {
      return res.redirect(302, '/maintenance');
    }
    return next();
  }

  try {
    const result = await getMaintenanceStatus();
    ok = result.ok;
    reason = result.reason;
    cached = { ok, reason, at: now };
  } catch (err) {
    logger.warn('Maintenance check failed', { message: err.message });
    cached = { ok: false, reason: 'check_error', at: now };
    ok = false;
  }

  if (!ok) {
    logger.warn('App entered maintenance mode', { reason: reason || 'database_or_volume' });
    return res.redirect(302, '/maintenance');
  }

  next();
}

module.exports = { maintenanceMode };
