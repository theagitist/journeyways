/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * URL helpers for the EN-default / localized route scheme.
 * Default language (en) lives at bare paths; fr/es get a /fr or /es prefix.
 */

const DEFAULT_LANG = 'en';
const SUPPORTED_LANGS = ['en', 'fr', 'es'];

/**
 * Prepends /:lang when the language is supported and non-default.
 * Accepts either a string language or an Express req (reads res.locals.language or req.language).
 * @param {string} path - Path starting with '/'
 * @param {string|import('express').Request} langOrReq
 * @returns {string}
 */
function getLocalizedUrl(path, langOrReq) {
  const lang = typeof langOrReq === 'string'
    ? langOrReq
    : (langOrReq && (
        (langOrReq.res && langOrReq.res.locals && langOrReq.res.locals.language) ||
        langOrReq.language
      )) || DEFAULT_LANG;

  if (!SUPPORTED_LANGS.includes(lang) || lang === DEFAULT_LANG) return path;
  return '/' + lang + (path.startsWith('/') ? path : '/' + path);
}

/** Clamp any language code to a supported one, falling back to the default. */
function validateLanguage(lng) {
  return SUPPORTED_LANGS.includes(lng) ? lng : DEFAULT_LANG;
}

/**
 * Resolve the active language for a request: the detected request language,
 * then the signed-in user's saved preference, then the default. Always
 * validated, so the result is guaranteed to be a supported code.
 */
function getRequestLanguage(req) {
  const raw = (req && (
    req.language ||
    (req.user && req.user.preferences && req.user.preferences.language)
  )) || DEFAULT_LANG;
  return validateLanguage(raw);
}

module.exports = {
  DEFAULT_LANG,
  SUPPORTED_LANGS,
  getLocalizedUrl,
  validateLanguage,
  getRequestLanguage,
};
