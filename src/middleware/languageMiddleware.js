/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Sets request language from user preferences and exposes t/tt/language on
 * res.locals. `tt(key, fallback)` returns the translation if i18next resolves
 * the key, or `fallback` otherwise (including when the key itself is returned,
 * which i18next does for misses). Keeps templates out of the long
 * `typeof t !== 'undefined' && t('key') ? t('key') : 'fallback'` pattern.
 */
const { SUPPORTED_LANGS } = require('../utils/url.js');

async function languageMiddleware(req, res, next) {
  const lang = req.user?.preferences?.language;
  if (lang && SUPPORTED_LANGS.includes(lang)) {
    await req.i18n.changeLanguage(lang);
  }
  const t = req.t || ((k) => k);
  res.locals.t = t;
  res.locals.tt = (key, fallback = '') => {
    const out = t(key);
    return (out && out !== key) ? out : fallback;
  };
  res.locals.language = req.language || 'en';
  res.locals.user = req.user || null;
  res.locals.currentPath = req.path || '/';
  next();
}

module.exports = { languageMiddleware };
