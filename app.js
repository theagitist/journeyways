/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 */
require('dotenv').config({ quiet: true });
const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const morgan = require('morgan');
const cors = require('cors');

const { validateEnv } = require('./src/config/validateEnv.js');
const envCheck = validateEnv();

const app = express();

// Behind nginx on localhost:1976: trust exactly one proxy hop so req.ip
// reflects X-Forwarded-For instead of 127.0.0.1, letting rate limits and
// audit logs see real client IPs.
app.set('trust proxy', 1);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

if (!envCheck.isValid) {
  // Safe Mode: minimal app so the server can still listen and serve a diagnostic page.
  app.use(morgan('combined', { stream: { write: (msg) => process.stderr.write(msg.trim() + '\n') } }));
  // origin:false rejects all CORS requests; the diagnostic page is same-origin only.
  app.use(cors({ origin: false, credentials: true }));
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  app.use((req, res) => {
    const missing = process.env.NODE_ENV === 'development' ? envCheck.missing : undefined;
    res.status(503).render('diagnostic', { missing });
  });

  const { errorHandler } = require('./src/middleware/errorMiddleware.js');
  app.use(errorHandler);
  module.exports = { app, safeMode: true };
  return;
}

// Full app: all middleware and routes.
const { logger } = require('./src/config/logger.js');
const { errorHandler } = require('./src/middleware/errorMiddleware.js');
const { maintenanceMode } = require('./src/middleware/maintenanceMiddleware.js');
const { i18next, i18nextMiddleware } = require('./src/config/i18n.js');
const { optionalAuthenticateJWT } = require('./src/middleware/authMiddleware.js');
const { csrfInit } = require('./src/middleware/csrfMiddleware.js');
const { requireLocale, SUPPORTED_LANGS: LOCALE_LANGS } = require('./src/middleware/localeMiddleware.js');
const { getLocalizedUrl } = require('./src/utils/url.js');
const sessionMiddleware = require('./src/config/session.js');
const { languageMiddleware } = require('./src/middleware/languageMiddleware.js');
const { securityMiddleware } = require('./src/config/security.js');
const { APP_VERSION } = require('./src/utils/version.js');

const systemRoutes = require('./src/routes/systemRoutes.js');
const adminRoutes = require('./src/routes/adminRoutes.js');
const authController = require('./src/controllers/authController.js');
const { authenticateJWT } = require('./src/middleware/authMiddleware.js');
const { serveAvatar } = require('./src/controllers/profileImageController.js');
const { catchAsync } = require('./src/utils/catchAsync.js');

// Middleware order: logging, CORS, security, body/cookies, then static and routes. Error handler last.
// Session sets cookies with HttpOnly, Secure (in production), SameSite=Lax (see src/config/session.js).
app.use(morgan('combined', { stream: { write: (msg) => logger.info(msg.trim()) } }));
// Restrict to the canonical site origin. Any other origin gets no CORS headers,
// so credentialed cross-site requests (and the cookie-auth they would carry)
// are blocked by the browser's same-origin policy.
app.use(cors({ origin: process.env.APP_URL, credentials: true }));
app.use((req, res, next) => {
  res.locals.nonce = crypto.randomBytes(16).toString('base64');
  next();
});
app.use(securityMiddleware);
app.use(require('cookie-parser')());
app.use(sessionMiddleware);
app.use(require('connect-flash')());
// 300kb: a character sketch can hold an uploaded picture under its strokes.
// Pictures players make are sent as data URLs: that one route takes more.
const jsonSmall = express.json({ limit: '300kb' });
const jsonDrawing = express.json({ limit: '4mb' });
app.use((req, res, next) => (/^\/play\/[^/]+\/drawings$/.test(req.path) ? jsonDrawing : jsonSmall)(req, res, next));
app.use(express.urlencoded({ extended: true }));
app.use(csrfInit);

app.use(i18nextMiddleware.handle(i18next));
app.use(optionalAuthenticateJWT);
app.use(languageMiddleware);
app.use((req, res, next) => {
  res.locals.currentPath = req.path;
  // localUrl('/profile') -> '/profile' (en) or '/fr/profile' (fr/es).
  // Controllers prefer the imported getLocalizedUrl directly; this exposes the
  // same helper to EJS templates.
  res.locals.localUrl = (p) => getLocalizedUrl(p, res.locals.language);
  next();
});

app.locals.turnstileSiteKey = process.env.TURNSTILE_SITE_KEY || '';
app.locals.appVersion = APP_VERSION;
// The single game-component renderer (cards, tiles, future tokens) shared by
// server EJS and the browser. One source of truth; see public/js/game-components.js.
const gameComponents = require('./public/js/game-components.js');
app.locals.cardFace = gameComponents.cardFace;
app.locals.cardBack = gameComponents.cardBack;
app.locals.tileFace = gameComponents.tileFace;
app.locals.tileBack = gameComponents.tileBack;
// Asset cache-bust: stamp links with the file mtime so a rebuild
// guarantees fresh content without bumping the app version. Read once
// at module load (PM2 restart after deploy refreshes these).
function bust(rel) {
  try {
    const s = require('node:fs').statSync(path.join(__dirname, 'public', rel));
    return Math.floor(s.mtimeMs).toString(36);
  } catch {
    return APP_VERSION;
  }
}
app.locals.cssBust = bust('css/style.css');
app.locals.jsBust = bust('js/room-client.js');
app.locals.dashboardJsBust = bust('js/dashboard-presence.js');
app.locals.cardsJsBust = bust('js/cards.js');
app.locals.tilesJsBust = bust('js/tiles.js');
app.locals.componentsCssBust = bust('css/game-components.css');
app.locals.tableCssBust = bust('css/game-table.css');
app.locals.tableJsBust = bust('js/game-table.js');
app.locals.lockJsBust = bust('js/room-lock.js');
app.locals.chatJsBust = bust('js/room-chat.js');
app.locals.componentsJsBust = bust('js/game-components.js');
app.use(express.static(path.join(__dirname, 'public'), {
  // 1 hour is conservative (we don't fingerprint asset URLs), but keeps
  // browsers from re-GETting CSS/JS on every navigation. ETag stays on so
  // updates still propagate.
  maxAge: '1h',
}));

if (process.env.USER_PROFILES_PATH) {
  // Privacy-gated avatar route. Avatars may include user-uploaded photos that
  // identify the owner, so a public static mount would expose PII to anyone
  // who guesses a userId. Gate every fetch on (a) a valid JWT and (b) either
  // self-fetch or shared-room membership; see profileImageController.
  app.get('/uploads/profiles/:userId/pfp.png', authenticateJWT, catchAsync(serveAvatar));
}

app.use(maintenanceMode);

app.get('/maintenance', (req, res) => res.render('maintenance'));

app.get('/change-language/:lng', optionalAuthenticateJWT, (typeof catchAsync === 'function' ? catchAsync(authController.changeLanguage) : authController.changeLanguage));

// Consent gate: any logged-in user whose latest accepted policy version is
// older than the current one in src/config/policyVersions.js is bounced to
// /auth/reaffirm-consent. Anonymous traffic and exempt paths (legal pages,
// logout, the reaffirm route itself) pass through unconditionally. Mounted
// after maintenanceMode (which has site-down priority) and after
// /change-language (so users on the reaffirm page can still switch locale).
const { requireCurrentConsent } = require('./src/middleware/consentMiddleware.js');
app.use(catchAsync(requireCurrentConsent));

app.use('/', require('./src/routes/static.js'));
app.use('/', require('./src/routes/legalRoutes.js'));
try {
  const authRoutes = require('./src/routes/authRoutes.js');
  app.use('/', authRoutes.redirectsRouter);
  app.use('/auth', authRoutes.router);
  app.use('/:lang/auth', requireLocale, authRoutes.router);
} catch (err) {
  logger.error('Critical route load error', { message: err.message, stack: err.stack });
}
// Admin routes: require session (and optionalAuthenticateJWT) above
app.use(['/admin', '/:lang/admin'], adminRoutes);
app.use('/', require('./src/routes/userRoutes.js'));
app.use('/:lang', requireLocale, require('./src/routes/userRoutes.js'));
app.use('/', systemRoutes);
app.use(['/rooms', '/:lang/rooms'], require('./src/routes/roomRoutes.js'));
app.use(['/play', '/:lang/play'], require('./src/routes/playRoutes.js'));
app.use(['/journals', '/:lang/journals'], require('./src/routes/journalRoutes.js'));
app.use(['/research', '/:lang/research'], require('./src/routes/researcherRoutes.js'));
// Mount /api before the /:lang/cards and /:lang/tiles mounts, which would
// otherwise match /api/cards or /api/tiles (lang = "api") and render the HTML
// gallery instead of JSON.
app.use('/api', require('./src/routes/apiRoutes.js'));
app.use(['/cards', '/:lang/cards'], require('./src/routes/cardsRoutes.js'));
app.use(['/tiles', '/:lang/tiles'], require('./src/routes/tilesRoutes.js'));

// Landing page; will become the main service status page as game features are added.
app.get('/', (req, res) => {
  res.render('landing', { version: APP_VERSION });
});

// Localized root paths: /en, /en/, /fr, /fr/, /es, /es/ -> landing page
// (fixes "Cannot GET /en/" after language switch). next() (not 'route') lets
// unknown prefixes fall through to the 404 handler below instead of dead-ending.
app.get(['/:lang', '/:lang/'], (req, res, next) => {
  if (!LOCALE_LANGS.includes(req.params.lang)) return next();
  res.render('landing', { version: APP_VERSION, language: req.params.lang });
});

// Catch-all for unmatched routes so the error handler can render the localized 404 page.
const { AppError } = require('./src/utils/appError.js');
app.use((req, res, next) => next(new AppError('Not found', 404, { key: 'errors.not_found' })));

// Error handler must be last so unhandled errors from any route are caught.
app.use(errorHandler);

module.exports = { app, safeMode: false };
