/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Auth routes: mounted at / (e.g. GET /login, POST /login, GET /register, POST /register, GET /dashboard).
 * Login is rate-limited; registration is rate-limited and protected by Turnstile.
 */
const express = require('express');
const authController = require('../controllers/authController.js');
const { authenticateJWT, optionalAuthenticateJWT } = require('../middleware/authMiddleware.js');
const { csrfVerify } = require('../middleware/csrfMiddleware.js');
const { rateLimit } = require('../middleware/rateLimit.js');
const { catchAsync } = require('../utils/catchAsync.js');

const router = express.Router();

if (typeof authenticateJWT !== 'function' || typeof optionalAuthenticateJWT !== 'function') {
  throw new Error('authRoutes: authenticateJWT and optionalAuthenticateJWT must be functions. Check authMiddleware.js exports.');
}

// Redirects from root paths to /auth/* (mount redirectsRouter at / in app)
const redirectsRouter = express.Router();
redirectsRouter.get('/dashboard', (req, res) => res.redirect('/auth/dashboard'));
redirectsRouter.get('/verify/:token', (req, res) => res.redirect('/auth/verify/' + req.params.token));

// Limit login attempts per IP: 5 per 15 minutes (protects participants' accounts)
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 5 });

// Limit registration: 5 per hour per IP (anti-spam)
const registerLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 5 });

// Limit resend verification: 3 per hour per IP
const resendLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 3 });

// Limit availability checks: 60 per minute per IP (real-time UX without abuse)
const availabilityLimiter = rateLimit({ windowMs: 60 * 1000, max: 60 });

router.get('/login', optionalAuthenticateJWT, authController.renderLogin);
router.post('/login', loginLimiter, csrfVerify, catchAsync(authController.login));
router.get('/register', optionalAuthenticateJWT, authController.renderRegister);
router.get('/check-availability', availabilityLimiter, optionalAuthenticateJWT, catchAsync(authController.checkAvailability));
// Turnstile runs *before* the rate limiter so failed-CAPTCHA bots don't burn
// the per-IP register quota that legitimate users behind the same egress NAT
// share with them.
router.post('/register', catchAsync(authController.turnstileMiddleware), registerLimiter, csrfVerify, catchAsync(authController.register));
// Fragment-based verification flow. The email link is /auth/verify#token=...,
// so the token lives in the URL fragment and never lands in nginx access logs.
// GET renders a CSP-nonced stub that reads `location.hash` and POSTs the
// token in the body; POST validates the token atomically via userModel.verify.
router.get('/verify', authController.renderVerifyStub);
router.post('/verify', csrfVerify, catchAsync(authController.consumeVerifyToken));
// Legacy path-segment route. Burns down 24h of in-flight email links from
// before the fragment-based flow shipped; new emails never use this URL.
router.get('/verify/:token', catchAsync(authController.verify));
router.get('/resend-verification', (req, res) =>
  res.render('auth_layout', {
    partial: 'auth/resend_form',
    pageTitle: (res.locals.t ? res.locals.t('login.resendVerification') : 'Resend Verification') + ' | JOURNEYWAYS',
  })
);
router.post('/resend-verification', resendLimiter, csrfVerify, catchAsync(authController.resendVerification));
router.get('/forgot-password', optionalAuthenticateJWT, authController.renderForgotPassword);
router.post('/forgot-password', resendLimiter, csrfVerify, catchAsync(authController.forgotPassword));
router.get('/reset-password', optionalAuthenticateJWT, catchAsync(authController.renderResetPassword));
// Tighter window than forgot-password: a token only goes through one reset, so
// 5 attempts per 15 minutes is more than enough for a legitimate user fixing
// typos and below the threshold needed to brute-force a 256-bit token.
const resetPasswordLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 5 });
router.post('/reset-password', resetPasswordLimiter, csrfVerify, catchAsync(authController.resetPassword));
router.get('/me', authenticateJWT, authController.getMe);

router.get('/dashboard', authenticateJWT, catchAsync(async (req, res, next) => {
  if (typeof authController.getDashboard === 'function') {
    return authController.getDashboard(req, res, next);
  }
  res.status(500).send('Dashboard handler not found');
}));

router.get('/logout', (req, res, next) => {
  if (typeof authController.logoutGet === 'function') {
    return authController.logoutGet(req, res, next);
  }
  res.redirect('/auth/login');
});

router.post('/logout', csrfVerify, authController.logout);

// Soft-delete pipeline. The delete form is auth-gated; the cancel paths
// split: an in-app cancel (for users who logged in and saw the
// pending-deletion page) reads `req.session.pendingDeletionUserId`, while
// the email-link cancel uses a fragment-based stub that POSTs the token in
// the body so the token never lands in nginx access logs. A modest limiter
// caps abuse on both endpoints.
const deletionLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 10 });
router.get('/delete-account', authenticateJWT, catchAsync(authController.renderDeleteAccount));
router.post('/delete-account', authenticateJWT, deletionLimiter, csrfVerify, catchAsync(authController.deleteAccount));
router.get('/delete-account/scheduled', authController.renderDeleteAccountScheduled);
router.get('/pending-deletion', catchAsync(authController.renderPendingDeletion));
// Two POSTs to the same path: the session-scoped one runs first and only
// fires when the body has no `token` (the email-link path always carries a
// token). Splitting on path keeps the surface smaller; we route by body
// presence here for simplicity.
router.post('/cancel-deletion', deletionLimiter, csrfVerify, catchAsync(async (req, res, next) => {
  if (req.body && typeof req.body.token === 'string' && req.body.token.trim().length > 0) {
    return authController.consumeCancelDeletionToken(req, res, next);
  }
  return authController.cancelDeletionFromSession(req, res, next);
}));
router.get('/cancel-deletion', authController.renderCancelDeletionStub);

// Re-affirm consent: the gate target for users whose stored policy versions
// are stale. Same rate-limit shape as deletion (modest cap on abuse); same
// CSRF + auth requirements as any state-changing auth route.
const reaffirmConsentLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 10 });
router.get('/reaffirm-consent', authenticateJWT, catchAsync(authController.renderReaffirmConsent));
router.post('/reaffirm-consent', authenticateJWT, reaffirmConsentLimiter, csrfVerify, catchAsync(authController.reaffirmConsent));

module.exports = {
  router: router,
  redirectsRouter: redirectsRouter,
};
