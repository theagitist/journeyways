/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * i18next configuration for multi-language support (en, fr, es).
 * Backend loads from src/locales/{{lng}}/translation.json.
 */
const path = require('node:path');
const i18next = require('i18next');
const Backend = require('i18next-fs-backend');
const middleware = require('i18next-http-middleware');

const localesPath = path.join(__dirname, '..', 'locales');

const i18nPromise = i18next
  .use(Backend)
  .use(middleware.LanguageDetector)
  .init({
    fallbackLng: 'en',
    supportedLngs: ['en', 'fr', 'es'],
    preload: ['en', 'fr', 'es'],
    backend: {
      loadPath: path.join(localesPath, '{{lng}}', 'translation.json'),
    },
    detection: {
      order: ['querystring', 'cookie', 'header'],
      caches: ['cookie'],
      lookupQuerystring: 'lng',
      lookupCookie: 'i18next',
      lookupHeader: 'accept-language',
    },
  });

module.exports = { i18next, i18nextMiddleware: middleware, i18nPromise };
