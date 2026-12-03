/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Current versions of user-facing legal policies. Version strings are
 * YYYY-MM-DD effective dates so they are unambiguous, sortable, and
 * self-describing in audit-log rows. Bumping a version is a one-line edit
 * here, made in the same commit as the policy text change in
 * views/legal/{terms,privacy}.ejs.
 *
 * Persisted alongside acceptance in the consent_events table (see
 * SCHEMA.sql §9). Middleware src/middleware/requireCurrentConsent.js
 * compares the user's latest acceptance against these values and redirects
 * to /auth/reaffirm-consent on mismatch.
 */
module.exports = {
  tos: {
    version: '2026-11-16',
    effective: '2026-11-16',
  },
  privacy: {
    version: '2026-11-24',
    effective: '2026-11-24',
  },
  // The research consent form shown and signed in research rooms
  // (views/research/consent_form.ejs). Stored with each signature in
  // journals.research_consent. Bump when the form's text changes.
  researchConsent: {
    version: '2026-11-03',
  },
};
