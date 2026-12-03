/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Legal pages: Terms of Service and Privacy Policy. No auth required.
 * Version and effective date are pulled from src/config/policyVersions.js so
 * the per-page label and the persisted consent rows always match.
 */
const policyVersions = require('../config/policyVersions.js');

function renderToS(req, res) {
  res.render('legal/terms', { policy: policyVersions.tos });
}

function renderPrivacy(req, res) {
  res.render('legal/privacy', { policy: policyVersions.privacy });
}

function renderSecurity(req, res) {
  res.render('legal/security');
}

module.exports = {
  renderToS,
  renderPrivacy,
  renderSecurity,
};
