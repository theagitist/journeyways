/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Consent gate: blocks authenticated users from reaching the app until the
 * version of every legal policy they accepted matches the current version
 * in src/config/policyVersions.js. Stale users are redirected to
 * /auth/reaffirm-consent, where they read the new policy text and accept.
 *
 * Anonymous requests pass through (registration is where consent first
 * gets captured). Exempt paths are kept tight so the redirect target and
 * the policy text itself stay reachable mid-reaffirmation.
 */
const consentModel = require('../models/consentModel.js');
const policyVersions = require('../config/policyVersions.js');
const { logger } = require('../config/logger.js');

const EXEMPT_PREFIXES = Object.freeze([
  '/terms',
  '/privacy',
  '/security',
  '/auth/logout',
  '/auth/reaffirm-consent',
  '/auth/pending-deletion',
  '/maintenance',
  '/change-language',
]);

const LOCALE_RE = /^\/(en|fr|es)(?=\/|$)/;

function isExempt(reqPath) {
  const stripped = reqPath.replace(LOCALE_RE, '') || '/';
  for (const prefix of EXEMPT_PREFIXES) {
    if (stripped === prefix || stripped.startsWith(prefix + '/')) return true;
  }
  return false;
}

async function requireCurrentConsent(req, res, next) {
  if (!req.user || !req.user.id) return next();
  if (isExempt(req.path)) return next();

  let latest;
  try {
    latest = await consentModel.latestVersionsForUser(req.user.id);
  } catch (err) {
    // A DB hiccup must not lock a user out of the app. Log and let the
    // request through; the next request will re-check.
    logger.warn('requireCurrentConsent lookup failed; allowing request', {
      userId: req.user.id,
      message: err.message,
    });
    return next();
  }

  const stale =
    latest.tos !== policyVersions.tos.version ||
    latest.privacy !== policyVersions.privacy.version;
  if (!stale) return next();

  const wantsJson =
    req.xhr || (req.get('accept') || '').includes('application/json');
  if (wantsJson) {
    return res
      .status(409)
      .json({ error: 'consent_required', redirect: '/auth/reaffirm-consent' });
  }
  return res.redirect('/auth/reaffirm-consent');
}

module.exports = { requireCurrentConsent, isExempt };
