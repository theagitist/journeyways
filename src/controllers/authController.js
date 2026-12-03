/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Auth controller: register, login, verify. Uses userModel and JWT.
 * Throws AppError for operational failures; errors propagate to errorHandler.
 * Privacy: no PII logged.
 */
const crypto = require('node:crypto');
const argon2 = require('argon2');
const jwt = require('jsonwebtoken');
const userModel = require('../models/userModel.js');
const systemModel = require('../models/systemModel.js');
const roomModel = require('../models/roomModel.js');
const consentModel = require('../models/consentModel.js');
const invitationModel = require('../models/invitationModel.js');
const sessionModel = require('../models/sessionModel.js');
const cardController = require('./cardController.js');
const policyVersions = require('../config/policyVersions.js');
const presence = require('../socket/presence.js');
const { sendVerificationEmail, sendPasswordResetEmail } = require('./emailController.js');
const { AppError } = require('../utils/appError.js');
const { logger } = require('../config/logger.js');

const { JWT_SECRET } = require('../config/jwt.js');
const TURNSTILE_SECRET = process.env.TURNSTILE_SECRET_KEY;
const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const { SESSION_MAX_AGE_MS, getAuthCookieOptions } = require('../config/session.js');
const { SUPPORTED_LANGS, validateLanguage, getRequestLanguage } = require('../utils/url.js');
const {
  USERNAME_MIN, USERNAME_MAX, PASSWORD_MIN, EMAIL_REGEX, PASSWORD_POLICY, meetsPasswordPolicy,
} = require('../utils/validators.js');

// Precompute a real argon2id hash of a random secret at module load. When
// login() is called with an unknown email, we run argon2.verify against this
// dummy so the response time stays in the same ballpark as the known-email
// path. Without it, the no-user branch returns ~50-100ms faster than the
// match branch, leaking account existence by timing.
// Params must mirror the production hash params used in userModel/admin.create.
const DUMMY_PASSWORD_HASH_PROMISE = argon2
  .hash(crypto.randomBytes(32).toString('hex'), {
    type: argon2.argon2id,
    timeCost: 2,
    memoryCost: 19456,
  })
  .catch((err) => {
    logger.warn('Failed to precompute dummy password hash for login timing equalization', { message: err.message });
    return null;
  });

/**
 * Maps error messages to redirect-safe error codes (no PII).
 * @param {string} message
 * @returns {string}
 */
function registerErrorToCode(message) {
  if (message.includes('already in use')) return 'duplicate';
  if (message.includes('Verification required') || message.includes('Verification failed') || message.includes('Security verification failed')) return 'verification';
  if (message.includes('Terms of Service') || message.includes('Privacy Policy')) return 'consent';
  if (message.includes('Username')) return 'username';
  if (message.includes('Email')) return 'email';
  if (message.includes('Password') || message.includes('security standards')) return 'password_policy';
  return 'generic';
}

/**
 * Verifies the Turnstile token with Cloudflare. Returns true on success;
 * returns false (with the failure already logged) when verification fails or
 * the secret is misconfigured. Used by both the route-level middleware and
 * any controller that wants to defend in depth.
 * @param {import('express').Request} req
 * @returns {Promise<boolean>}
 */
async function verifyTurnstileToken(req) {
  if (!TURNSTILE_SECRET) return true;

  const token = req.body && req.body['cf-turnstile-response'];
  if (!token || typeof token !== 'string' || token.length > 2048) {
    logger.warn('Turnstile verification failed: token missing or invalid length');
    return false;
  }

  const remoteip =
    req.ip ||
    (req.socket && req.socket.remoteAddress) ||
    (req.headers && req.headers['x-forwarded-for'] && String(req.headers['x-forwarded-for']).split(',')[0].trim()) ||
    undefined;

  const formData = new URLSearchParams();
  formData.append('secret', TURNSTILE_SECRET);
  formData.append('response', token);
  if (remoteip) formData.append('remoteip', remoteip);

  let response;
  try {
    response = await fetch(TURNSTILE_SITEVERIFY_URL, {
      method: 'POST',
      body: formData,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(3000),
    });
  } catch (err) {
    logger.warn('Turnstile siteverify request failed', { message: err.message });
    return false;
  }

  let result;
  try {
    result = await response.json();
  } catch (parseErr) {
    logger.warn('Turnstile siteverify response parse failed', { message: parseErr.message });
    return false;
  }
  if (!result || !result.success) {
    const codes = (result && result['error-codes']) || ['unknown'];
    logger.warn('Turnstile verification failed', { codes });
    return false;
  }
  return true;
}

/**
 * Express middleware: verifies Turnstile before any downstream handler runs.
 * Mounted *before* the rate limiter so failed-CAPTCHA bots don't burn the
 * limit quota legitimate users share with them. On failure, mirrors the
 * controller's existing error UX (form post -> redirect with error code,
 * JSON -> 400) so behaviour is unchanged from the user's perspective.
 */
async function turnstileMiddleware(req, res, next) {
  const ok = await verifyTurnstileToken(req);
  if (ok) return next();
  const isFormPost = req.get('Content-Type')?.includes('application/x-www-form-urlencoded');
  const lng = (req.language || req.lng || 'en').toString().toLowerCase();
  const safeLang = validateLanguage(lng);
  if (isFormPost) {
    return res.redirect('/' + safeLang + '/auth/register?error=verification');
  }
  return res.status(400).json({ error: 'Security verification failed. Please try again.' });
}

/**
 * GET /auth/login - Renders login form. Redirects to dashboard if already logged in.
 * @param {import('express').Request} req - req.user from optionalAuthenticateJWT
 * @param {import('express').Response} res
 */
function renderLogin(req, res) {
  if (req.user) {
    return res.redirect('/auth/dashboard');
  }
  res.render('auth_layout', {
    partial: 'auth/login_form',
    pageTitle: (res.locals.t ? res.locals.t('login.title') : 'Sign in') + ' | JOURNEYWAYS',
    error: req.query.error,
    verified: req.query.verified,
    registered: req.query.registered,
    success: req.query.success,
  });
}

/**
 * GET /auth/register - Renders registration form. Redirects to dashboard if already logged in.
 * If allow_registration is false, renders page with alert and hides the form.
 * @param {import('express').Request} req - req.user from optionalAuthenticateJWT
 * @param {import('express').Response} res
 */
async function renderRegister(req, res) {
  if (req.user) {
    return res.redirect('/auth/dashboard');
  }
  const settings = await systemModel.getSettings();
  const allowRegistration = settings && (settings.allow_registration === true || settings.allow_registration === 1);
  res.render('auth_layout', {
    partial: 'auth/register_form',
    pageTitle: (res.locals.t ? res.locals.t('register.createResearcherProfile') : 'Create Player Profile') + ' | JOURNEYWAYS',
    error: req.query.error,
    turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || '',
    registrationDisabled: !allowRegistration,
  });
}

/**
 * GET /auth/check-availability?field=username|email&value=...
 * Returns { available: true } or { available: false }. No PII in logs.
 * @param {import('express').Request} req - query: { field, value }
 * @param {import('express').Response} res
 */
async function checkAvailability(req, res) {
  const field = (req.query.field || '').toString().toLowerCase();
  const value = (req.query.value || '').toString().trim();
  if (field !== 'username' && field !== 'email') {
    return res.status(400).json({ available: false });
  }
  if (value.length > 255) {
    return res.json({ available: true });
  }
  // Anonymous callers always get { available: true }. The endpoint exists for
  // the registration form's live "is this taken?" feedback, but a truthful
  // public response makes the route an unauthenticated existence oracle for
  // usernames and emails (60/min per IP × 24h = 86k confirmed lookups per IP
  // per day, more behind a botnet). The unique constraint at INSERT time is
  // the actual enforcement; new registrants see the duplicate error on form
  // submit (handled in register()'s ER_DUP_ENTRY branch). Authenticated
  // callers -- admin tooling that may legitimately want to verify a name --
  // still get the real answer.
  if (!req.user) {
    return res.json({ available: true });
  }
  let existing = null;
  if (field === 'username') {
    existing = await userModel.findByUsername(value);
  } else {
    existing = await userModel.findByEmail(value);
  }
  res.json({ available: !existing });
}

/**
 * POST /register
 * Validates username, email, password; creates user; sends verification email.
 * Turnstile must be verified before this runs. No PII in logs.
 * @param {import('express').Request} req - body: { username, email, password, cf-turnstile-response }
 * @param {import('express').Response} res
 */
async function register(req, res) {
  const isFormPost = req.get('Content-Type')?.includes('application/x-www-form-urlencoded');
  const { username, email, password, agree_legal } = req.body || {};
  const lang = (req.language || req.lng || 'en').toString().toLowerCase();
  const safeLang = validateLanguage(lang);

  const settings = await systemModel.getSettings();
  const allowRegistration = settings && (settings.allow_registration === true || settings.allow_registration === 1);
  if (!allowRegistration) {
    if (isFormPost) {
      return res.redirect('/' + safeLang + '/auth/register?error=registration_disabled');
    }
    return res.status(403).json({ error: 'Registration is currently closed.' });
  }

  try {
    // Turnstile is now verified by turnstileMiddleware mounted before the
    // rate limiter; reaching this controller means the token was valid.
    const consentGiven = agree_legal === 'on' || agree_legal === true;
    if (!consentGiven) {
      throw new AppError('You must agree to the Terms of Service and Privacy Policy to continue.', 400, { key: 'errors.terms_required' });
    }

    if (!username || typeof username !== 'string') {
      throw new AppError('Username is required', 400, { key: 'errors.username_required' });
    }
    const u = username.trim();
    if (u.length < USERNAME_MIN || u.length > USERNAME_MAX) {
      throw new AppError(
        `Username must be ${USERNAME_MIN}-${USERNAME_MAX} characters`,
        400,
        { key: 'errors.username_length', opts: { min: USERNAME_MIN, max: USERNAME_MAX } }
      );
    }

    if (!email || typeof email !== 'string') {
      throw new AppError('Email is required', 400, { key: 'errors.email_required' });
    }
    const e = email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(e)) {
      throw new AppError('Invalid email format', 400, { key: 'errors.email_invalid' });
    }

    if (!password || typeof password !== 'string') {
      throw new AppError('Password is required', 400, { key: 'errors.password_required' });
    }
    if (!meetsPasswordPolicy(password)) {
      throw new AppError('Password does not meet the required security standards.', 400, { key: 'errors.password_weak' });
    }

    const { id, verification_token } = await userModel.create({
      username: u,
      email: e,
      password,
      profile_pic_path: null,
    });

    // Record acceptance of ToS and Privacy at the version current at
    // registration. On failure we log and continue: requireCurrentConsent
    // will catch a user with missing consent rows on first login and route
    // them through /auth/reaffirm-consent, so the audit trail self-heals.
    try {
      await consentModel.recordRegistration({
        userId: id,
        tosVersion: policyVersions.tos.version,
        privacyVersion: policyVersions.privacy.version,
        ip: req.ip || null,
      });
    } catch (consentErr) {
      logger.warn('Consent record write failed at registration; reaffirm flow will catch this on first login', {
        userId: id,
        message: consentErr.message,
      });
    }

    const avatarGenerator = require('../utils/avatarGenerator.js');
    avatarGenerator.generate(id).catch((err) => logger.warn('Avatar generation failed after registration', { userId: id, message: err.message }));

    // Log structured by userId (no username/email): the daily log file rotates
    // for 14 days and we don't want PII landing there for every signup.
    logger.info('User created, sending verification email', { userId: id });
    const emailTimeoutMs = 15000;
    try {
      const emailResult = await Promise.race([
        sendVerificationEmail({ email: e }, verification_token, { lng: safeLang }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Verification email send timeout')), emailTimeoutMs)
        )
      ]);
      if (emailResult && emailResult.error) {
        logger.warn('Verification email send failed or timed out', { message: emailResult.error.message });
      }
    } catch (emailErr) {
      logger.warn('Verification email send failed or timed out', { message: emailErr.message });
    }

    if (isFormPost) {
      return res.redirect('/' + safeLang + '/auth/login?registered=1');
    }
    return res.status(201).json({
      id,
      message: 'Registration successful. Check your email to verify your account.',
    });
  } catch (err) {
    if (err.code === '23505') {
      if (isFormPost) {
        return res.redirect('/' + safeLang + '/auth/register?error=duplicate');
      }
      throw new AppError('Email or username already in use', 409, { key: 'errors.duplicate_account' });
    }
    if (err.isOperational && isFormPost) {
      return res.redirect('/' + safeLang + '/auth/register?error=' + registerErrorToCode(err.message));
    }
    if (isFormPost) {
      logger.warn('Register form post: unhandled error', { message: err.message });
      return res.redirect('/' + safeLang + '/auth/register?error=generic');
    }
    throw err;
  }
}

/**
 * POST /login
 * Verifies password with Argon2; signs JWT only if user is_verified.
 * Form posts: redirect to /dashboard on success, /login?error=... on failure.
 * @param {import('express').Request} req - body: { email, password }
 * @param {import('express').Response} res
 */
async function login(req, res) {
  const isFormPost = req.get('Content-Type')?.includes('application/x-www-form-urlencoded');
  const { email, password } = req.body || {};
  const loginLang = (req.language || req.lng || 'en').toString().toLowerCase();
  const safeLang = validateLanguage(loginLang);

  if (!email || !password) {
    if (isFormPost) return res.redirect('/auth/login?error=required&lng=' + encodeURIComponent(safeLang));
    throw new AppError('Email and password are required', 400, { key: 'errors.email_password_required' });
  }

  const user = await userModel.findByEmail(email.trim().toLowerCase());
  // Equal-time path on unknown email: run argon2.verify against a dummy hash
  // so the response time doesn't leak whether the email exists. The dummy
  // never matches a real password (random secret), so the boolean result is
  // discarded; only the wall-clock cost is used.
  const dummyHash = await DUMMY_PASSWORD_HASH_PROMISE;
  const hashToVerify = (user && user.password_hash) || dummyHash;
  let passwordMatched = false;
  if (hashToVerify) {
    try {
      passwordMatched = await argon2.verify(hashToVerify, password);
    } catch {
      passwordMatched = false;
    }
  }
  if (!user || !passwordMatched) {
    if (isFormPost) return res.redirect('/auth/login?error=invalid&lng=' + encodeURIComponent(safeLang));
    throw new AppError('Invalid email or password', 401, { key: 'errors.invalid_credentials' });
  }

  if (!user.is_verified) {
    if (isFormPost) return res.redirect('/auth/login?error=unverified&lng=' + encodeURIComponent(safeLang));
    throw new AppError('Account not verified. Check your email for the verification link.', 403, { key: 'errors.account_unverified' });
  }

  // Soft-delete branch: if the account is in its 30-day grace window, do NOT
  // issue a JWT. Stash the user id in the session and redirect to the
  // pending-deletion page where they can cancel or let the deletion proceed.
  // JSON callers get a clear 403 with an error code so they can handle it.
  if (user.pending_delete_at) {
    if (isFormPost) {
      req.session.pendingDeletionUserId = user.id;
      return req.session.save((err) => {
        if (err) {
          logger.error('Session save error during pending-deletion login', { message: err.message });
          return res.redirect('/auth/login?error=session_fail&lng=' + encodeURIComponent(safeLang));
        }
        res.redirect('/auth/pending-deletion');
      });
    }
    throw new AppError('Account is pending deletion. Cancel the deletion to continue.', 403, { key: 'errors.account_pending_deletion' });
  }

  await userModel.updateLastLogin(user.id);

  const token = jwt.sign(
    { userId: user.id },
    JWT_SECRET,
    { expiresIn: '24h' }
  );

  if (isFormPost) {
    // Regenerate the session ID at the moment of authentication so any
    // pre-login session a fixation attacker may have planted is rotated.
    req.session.regenerate((regenErr) => {
      if (regenErr) {
        logger.error('Session regenerate error during login', { message: regenErr.message });
        return res.redirect('/auth/login?error=session_fail&lng=' + encodeURIComponent(safeLang));
      }
      req.session.userId = user.id;
      req.session.username = user.username;
      req.session.save((saveErr) => {
        if (saveErr) {
          logger.error('Session save error:', saveErr);
          return res.redirect('/auth/login?error=session_fail&lng=' + encodeURIComponent(safeLang));
        }
        res.cookie('token', token, getAuthCookieOptions());
        return res.redirect('/auth/dashboard');
      });
    });
    return;
  }

  // JSON-API path: callers authenticate by JWT, not by session, so fixation
  // does not apply. Session fields are still attached for any subsequent
  // form-post flow on the same client.
  req.session.userId = user.id;
  req.session.username = user.username;
  res.json({
    token,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
    },
  });
}

/**
 * GET /me
 * Returns the current logged-in user (requires authenticateJWT). No password hash.
 * @param {import('express').Request} req - req.user set by authenticateJWT
 * @param {import('express').Response} res
 */
function getMe(req, res) {
  res.json(req.user);
}

/**
 * GET /verify
 *
 * Renders the fragment-stub page. New verification emails point here with the
 * token in the URL fragment (`#token=...`); the fragment is never sent to the
 * server, so nginx access logs no longer record the token. The rendered page
 * runs a CSP-nonced inline script that pulls the token off `location.hash` and
 * POSTs it (with the session CSRF token) to /auth/verify.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
function renderVerifyStub(req, res) {
  res.render('auth_layout', {
    partial: 'auth/verify_stub',
    pageTitle: (res.locals.t ? res.locals.t('verify.stub_title') : 'Verifying your account') + ' | JOURNEYWAYS',
  });
}

/**
 * POST /verify
 *
 * Consumes the verification token submitted by the stub page's hidden form.
 * Validates atomically via userModel.verify (conditional UPDATE) so a replayed
 * second submission for the same token is rejected. Redirects to login with
 * success or error.
 *
 * @param {import('express').Request} req - body: { token }
 * @param {import('express').Response} res
 */
/**
 * Honours pending invitations once an account is verified. Open-play rooms join
 * immediately ("immediate access without needing to add it"); research rooms
 * are left pending because they still require the consent interstitial, reached
 * via the same invitation link after the person signs in. Best-effort: a failure
 * to join one room must not block verification.
 * @param {{ id: number, email: string }} user
 */
async function acceptOpenPlayInvitesOnVerify(user) {
  if (!user || !user.email) return;
  let pending;
  try {
    pending = await invitationModel.pendingForEmail(user.email);
  } catch (err) {
    logger.warn('Invite auto-accept lookup failed', { message: err.message });
    return;
  }
  for (const inv of pending) {
    if (inv.purpose !== 'open_play') continue; // research needs explicit consent
    try {
      await roomModel.joinRoom(user.id, inv.room_code);
      await invitationModel.markAccepted(inv.room_id, user.email, user.id);
    } catch (err) {
      logger.warn('Invite auto-accept join failed', { roomId: inv.room_id, message: err.message });
    }
  }
}

async function consumeVerifyToken(req, res) {
  const token = req.body && typeof req.body.token === 'string' ? req.body.token.trim() : '';
  if (!token) {
    return res.redirect('/auth/login?error=missing_token');
  }
  const user = await userModel.verify(token);
  if (!user) {
    return res.redirect('/auth/login?error=invalid_or_expired_token');
  }
  await acceptOpenPlayInvitesOnVerify(user);
  res.redirect('/auth/login?verified=1');
}

/**
 * GET /verify/:token  (legacy)
 *
 * Verification emails sent before the fragment-based flow shipped contain
 * `${APP_URL}/auth/verify/${token}`. Those tokens have a 24h TTL, so this
 * route is the burndown path for in-flight clicks; new emails never use it.
 * Behaviour is unchanged: validate the token, redirect to login.
 *
 * @param {import('express').Request} req - params: { token }
 * @param {import('express').Response} res
 */
async function verify(req, res) {
  const { token } = req.params;
  if (!token) {
    return res.redirect('/auth/login?error=missing_token');
  }

  const user = await userModel.verify(token);
  if (!user) {
    return res.redirect('/auth/login?error=invalid_or_expired_token');
  }

  await acceptOpenPlayInvitesOnVerify(user);
  res.redirect('/auth/login?verified=1');
}

/**
 * POST /auth/resend-verification - Sends a new verification email.
 * Always redirects with success to prevent email enumeration.
 * @param {import('express').Request} req - body: { email }
 * @param {import('express').Response} res
 */
async function resendVerification(req, res) {
  const email = (req.body?.email || req.query?.email || '').trim().toLowerCase();
  const lng = (req.language || req.lng || 'en').toString().toLowerCase();
  const safeLang = validateLanguage(lng);
  if (email && EMAIL_REGEX.test(email)) {
    const result = await userModel.regenerateVerificationToken(email);
    if (result) {
      const sendResult = await sendVerificationEmail({ email }, result.verification_token, { lng: safeLang });
      if (sendResult && sendResult.error) {
        logger.warn('Resend verification email failed', { message: sendResult.error.message });
      }
    }
  }
  res.redirect('/auth/login?success=resend');
}

/**
 * GET /auth/forgot-password - Renders the forgot-password form.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
function renderForgotPassword(req, res) {
  if (req.user) {
    return res.redirect('/auth/dashboard');
  }
  res.render('auth_layout', {
    partial: 'auth/forgot_password_form',
    pageTitle: (res.locals.t ? res.locals.t('auth.forgot_password') : 'Forgot password') + ' | JOURNEYWAYS',
  });
}

/**
 * POST /auth/forgot-password - Sends password reset email if account exists.
 * Always redirects with same success to prevent account enumeration.
 * @param {import('express').Request} req - body: { email }
 * @param {import('express').Response} res
 */
async function forgotPassword(req, res) {
  const email = (req.body?.email || '').trim().toLowerCase();
  const lng = (req.language || req.lng || 'en').toString().toLowerCase();
  const safeLang = validateLanguage(lng);

  // Fire-and-forget the lookup + email send so the response time is the same
  // whether the email matches an account or not. Awaiting the email send (a
  // multi-second SMTP round-trip on existing-account paths) would otherwise
  // leak account existence to anyone watching the wall clock.
  if (email && EMAIL_REGEX.test(email)) {
    Promise.resolve()
      .then(async () => {
        const result = await userModel.setPasswordResetToken(email);
        if (!result) return;
        const sendResult = await sendPasswordResetEmail(result.user, result.token, { lng: safeLang });
        if (sendResult && sendResult.error) {
          logger.warn('Password reset email send failed', { message: sendResult.error.message });
        }
      })
      .catch((err) => logger.warn('Password reset background task failed', { message: err.message }));
  }

  res.redirect('/auth/login?success=forgot');
}

/**
 * GET /auth/reset-password[?token=...]
 *
 * Two-phase POST-redirect-GET to keep the reset token off the URL:
 *
 *   1. Initial click from the email arrives with ?token=...; we validate, stash
 *      the token in session.resetToken, then 302 to the clean URL. The token
 *      shows up exactly once in nginx access logs and disappears from browser
 *      history after the redirect.
 *   2. The clean GET reads session.resetToken and renders the form. The form
 *      doesn't carry the token in a hidden input -- the POST handler reads it
 *      from the session too.
 *
 * Any failure (missing/invalid/expired token, race lost) bounces to login with
 * a generic error code so we don't leak whether the token existed at any point.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
async function renderResetPassword(req, res) {
  if (req.user) return res.redirect('/auth/dashboard');

  const queryToken = (req.query.token || '').toString().trim();

  if (queryToken) {
    // Phase 1: initial click. Validate, stash in session, redirect to clean URL.
    const user = await userModel.findByPasswordResetToken(queryToken);
    if (!user) {
      return res.redirect('/auth/login?error=invalid_or_expired_token');
    }
    req.session.resetToken = queryToken;
    return req.session.save((err) => {
      if (err) {
        logger.error('Session save failed during reset-password redirect', { message: err.message });
        return res.redirect('/auth/login?error=invalid_or_expired_token');
      }
      res.redirect('/auth/reset-password');
    });
  }

  // Phase 2: clean URL, no query. Use session.resetToken.
  const sessionToken = req.session && req.session.resetToken;
  if (!sessionToken) {
    return res.redirect('/auth/login?error=invalid_or_expired_token');
  }
  const user = await userModel.findByPasswordResetToken(sessionToken);
  if (!user) {
    delete req.session.resetToken;
    return res.redirect('/auth/login?error=invalid_or_expired_token');
  }

  res.render('auth_layout', {
    partial: 'auth/reset_password_form',
    pageTitle: (res.locals.t ? res.locals.t('auth.reset_password') : 'Reset password') + ' | JOURNEYWAYS',
    error: req.query.error,
  });
}

/**
 * POST /auth/reset-password
 *
 * Reads the reset token from the session (set by the GET handler), not from
 * req.body, so the token never travels in the form body either. Validates the
 * new password, hashes, then issues a conditional UPDATE atomic in the same
 * shape as userModel.verify -- a concurrent second submission for the same
 * token sees affectedRows = 0 and is rejected.
 *
 * @param {import('express').Request} req - body: { password, password_confirm }
 * @param {import('express').Response} res
 */
async function resetPassword(req, res) {
  const sessionToken = req.session && req.session.resetToken;
  if (!sessionToken) {
    return res.redirect('/auth/login?error=invalid_or_expired_token');
  }

  const password = req.body?.password;
  const passwordConfirm = req.body?.password_confirm;
  const backToForm = (errCode) => res.redirect('/auth/reset-password?error=' + errCode);

  if (typeof password !== 'string' || typeof passwordConfirm !== 'string' || password !== passwordConfirm) {
    return backToForm('mismatch');
  }
  if (!meetsPasswordPolicy(password)) {
    return backToForm('weak');
  }

  const user = await userModel.findByPasswordResetToken(sessionToken);
  if (!user) {
    delete req.session.resetToken;
    return res.redirect('/auth/login?error=invalid_or_expired_token');
  }

  const password_hash = await argon2.hash(password, {
    type: argon2.argon2id,
    timeCost: 2,
    memoryCost: 19456,
  });

  const result = await require('../db.js').query(
    `UPDATE users
     SET password_hash = $1, verification_token = NULL, token_expires = NULL
     WHERE id = $2
       AND verification_token = $3
       AND token_expires IS NOT NULL
       AND token_expires > NOW()`,
    [password_hash, user.id, sessionToken]
  );

  // Always clear the session token: success means it's consumed; failure means
  // it's stale and we don't want a back-button retry replaying it.
  delete req.session.resetToken;

  if (result.rowCount === 0) {
    return res.redirect('/auth/login?error=invalid_or_expired_token');
  }

  userModel.invalidateUserCache(user.id);
  return res.redirect('/auth/login?success=password_reset');
}

/**
 * GET /auth/logout
 * Destroys session, clears cookies, redirects to login. Safe when already logged out.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
function logoutGet(req, res) {
  const redirect = () => {
    res.clearCookie('journeyways_sid');
    res.clearCookie('token');
    res.redirect('/auth/login');
  };
  if (!req.session) {
    return redirect();
  }
  req.session.destroy((err) => {
    if (err) logger.error('Session destroy error', { message: err.message });
    redirect();
  });
}

/**
 * POST /logout
 * Clears the authentication cookie (and session when present). API responds with JSON.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
function logout(req, res) {
  const done = () => res.clearCookie('token').clearCookie('journeyways_sid').status(200).json({ message: 'Logged out' });
  if (!req.session) {
    return done();
  }
  req.session.destroy((err) => {
    if (err) logger.error('Session destroy error', { message: err.message });
    done();
  });
}

/**
 * GET /change-language/:lng (top-level route)
 * Sets language cookie; if logged in, updates user preferences. Redirects to same path with new lang prefix.
 * @param {import('express').Request} req - params: { lng }, req.user from optionalAuthenticateJWT
 * @param {import('express').Response} res
 */
async function changeLanguage(req, res) {
  const { lng } = req.params;
  if (!lng || !SUPPORTED_LANGS.includes(lng)) return res.redirect('/');

  res.cookie('i18next', lng, {
    maxAge: 365 * 24 * 60 * 60 * 1000,
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
  });
  if (req.user) {
    await userModel.updatePreferences(req.user.id, { language: lng });
  }

  const referer = req.headers.referer || '';
  let path = '/';
  try {
    const refUrl = new URL(referer, `${req.protocol}://${req.get('host')}`);
    path = refUrl.pathname.replace(/^\/(en|es|fr)/, '');
    if (path === '' || path === '/') path = '/';
  } catch (e) {
    path = '/';
  }
  // Ensure root redirect has trailing slash so /:lang/ route is matched
  const targetPath = (path === '/' ? '/' : path);
  res.redirect(`/${lng}${targetPath}`);
}

// =============================================================================
// SOFT-DELETE LIFECYCLE
//
// User-initiated account deletion runs in five steps:
//   1. GET  /auth/delete-account            -> renderDeleteAccount
//   2. POST /auth/delete-account            -> deleteAccount   (sched + email #1)
//   3. (cron, day 15)  reaper email #2
//   4. (cron, day 27)  reaper email #3
//   5. (cron, day 30+) reaper hard-delete + email #4
//
// Reversal paths:
//   - Login while pending  -> /auth/pending-deletion -> POST cancel-deletion
//   - Email link           -> /auth/cancel-deletion#token=... (fragment stub)
//   - Admin                -> /admin/pending-deletions (cancel or delete-now)
//
// Owned rooms with other players' journals BLOCK scheduling: the cascade-
// delete on `users` would silently destroy other players' journals via
// `rooms.created_by` -> `journals.room_id`. The user must clean those rooms
// up themselves before the deletion can be scheduled.
// =============================================================================

const {
  sendDeletionInitiatedEmail,
} = require('./emailController.js');

/**
 * GET /auth/delete-account
 * Renders the delete-account form. Surfaces blocking owned-rooms upfront so
 * the user knows the action is blocked before they fill in the form.
 */
async function renderDeleteAccount(req, res) {
  const user = await userModel.findById(req.user.id);
  if (!user) return res.redirect('/auth/dashboard');
  const blockingRooms = await userModel.findOwnedRoomsWithOthersJournals(user.id);
  const pendingDeleteAt = user.pending_delete_at || null;
  res.render('auth_layout', {
    partial: 'auth/delete_account_form',
    pageTitle: (res.locals.t ? res.locals.t('auth.delete_account_title') : 'Delete account') + ' | JOURNEYWAYS',
    user: { id: user.id, username: user.username, email: user.email },
    blockingRooms,
    pendingDeleteAt,
    error: req.query.error,
  });
}

/**
 * POST /auth/delete-account
 * Verifies password (argon2), verifies typed phrase (case-insensitive match
 * to username), runs the owned-rooms guard, schedules deletion, sends email
 * #1, logs the user out, redirects to a confirmation page.
 */
async function deleteAccount(req, res) {
  const userId = req.user.id;
  const fresh = await userModel.findById(userId);
  if (!fresh) return res.redirect('/auth/login');
  if (fresh.pending_delete_at) {
    // Already pending; idempotent: just bounce them to the confirmation page.
    return res.redirect('/auth/delete-account/scheduled');
  }

  const password = (req.body && req.body.password) || '';
  const confirmation = (req.body && req.body.confirmation) || '';

  let passwordOk = false;
  try {
    passwordOk = await argon2.verify(fresh.password_hash, password);
  } catch {
    passwordOk = false;
  }
  if (!passwordOk) {
    return res.redirect('/auth/delete-account?error=password');
  }
  if (typeof confirmation !== 'string' || confirmation.trim().toLowerCase() !== fresh.username.toLowerCase()) {
    return res.redirect('/auth/delete-account?error=confirmation');
  }

  const blockingRooms = await userModel.findOwnedRoomsWithOthersJournals(userId);
  if (blockingRooms.length > 0) {
    return res.redirect('/auth/delete-account?error=owned_rooms');
  }

  const result = await userModel.softDelete(userId, 30);
  if (!result) {
    // Race: someone else (admin?) set pending_delete_at between findById and
    // softDelete. Treat as success-equivalent.
    return res.redirect('/auth/delete-account/scheduled');
  }

  const eventId = crypto.randomUUID();
  logger.info('account_deletion_initiated', { event_id: eventId, user_id: userId });

  const lng = (req.language || 'en').toString().toLowerCase();
  const safeLang = validateLanguage(lng);
  sendDeletionInitiatedEmail(
    { email: fresh.email, username: fresh.username },
    result.deletion_cancel_token,
    result.pending_delete_at,
    { lng: safeLang }
  ).then((sendResult) => {
    if (sendResult && sendResult.error) {
      logger.warn('account_deletion_initiated_email_failed', { user_id: userId, message: sendResult.error.message });
    }
  }).catch((err) => {
    logger.warn('account_deletion_initiated_email_failed', { user_id: userId, message: err.message });
  });

  // Log the user out: clear JWT cookie and destroy the session before
  // redirecting. They cannot use the app while deletion is pending; if they
  // log back in, login() routes them to /auth/pending-deletion.
  res.clearCookie('token');
  res.clearCookie('journeyways_sid');
  if (req.session) {
    return req.session.destroy(() => res.redirect('/auth/delete-account/scheduled'));
  }
  res.redirect('/auth/delete-account/scheduled');
}

/**
 * GET /auth/delete-account/scheduled
 * Public page: confirmation that deletion is scheduled. Reachable without
 * auth so the post-logout redirect works.
 */
function renderDeleteAccountScheduled(req, res) {
  res.render('auth_layout', {
    partial: 'auth/delete_account_scheduled',
    pageTitle: (res.locals.t ? res.locals.t('auth.delete_account_scheduled_title') : 'Account deletion scheduled') + ' | JOURNEYWAYS',
  });
}

/**
 * GET /auth/pending-deletion
 * Reads session.pendingDeletionUserId (set by login() on a pending account),
 * renders a page with the scheduled-deletion date and a Cancel button. No
 * JWT is issued.
 */
async function renderPendingDeletion(req, res) {
  const userId = req.session && req.session.pendingDeletionUserId;
  if (!userId) {
    return res.redirect('/auth/login');
  }
  const user = await userModel.findById(userId);
  if (!user || !user.pending_delete_at) {
    delete req.session.pendingDeletionUserId;
    return res.redirect('/auth/login');
  }
  res.render('auth_layout', {
    partial: 'auth/pending_deletion',
    pageTitle: (res.locals.t ? res.locals.t('auth.pending_deletion_title') : 'Account scheduled for deletion') + ' | JOURNEYWAYS',
    pendingDeleteAt: user.pending_delete_at,
    username: user.username,
  });
}

/**
 * POST /auth/cancel-deletion
 * Session-scoped: clears pending_delete_at for the user identified in
 * session.pendingDeletionUserId, issues JWT, redirects to dashboard. Used
 * by the in-app "Cancel deletion" button on /auth/pending-deletion.
 */
async function cancelDeletionFromSession(req, res) {
  const userId = req.session && req.session.pendingDeletionUserId;
  if (!userId) {
    return res.redirect('/auth/login');
  }
  const cleared = await userModel.cancelDeletion(userId);
  if (!cleared) {
    delete req.session.pendingDeletionUserId;
    return res.redirect('/auth/login?error=invalid_or_expired_token');
  }
  const eventId = crypto.randomUUID();
  logger.info('account_deletion_cancelled', { event_id: eventId, user_id: userId, source: 'session' });

  await userModel.updateLastLogin(userId);
  const token = jwt.sign({ userId }, JWT_SECRET, { expiresIn: '24h' });

  // Regenerate alongside JWT issuance so the post-cancel session is unlinked
  // from any pre-cancel session ID. regenerate destroys the existing row and
  // creates a fresh one, so pendingDeletionUserId is dropped automatically.
  req.session.regenerate((regenErr) => {
    if (regenErr) {
      logger.error('Session regenerate error after cancel-deletion', { message: regenErr.message });
      return res.redirect('/auth/login?error=session_fail');
    }
    req.session.userId = userId;
    req.session.save((saveErr) => {
      if (saveErr) logger.error('Session save error after cancel-deletion', { message: saveErr.message });
      res.cookie('token', token, getAuthCookieOptions());
      res.redirect('/auth/dashboard?success=deletion_cancelled');
    });
  });
}

/**
 * GET /auth/cancel-deletion
 * Fragment-based stub for the email link. Mirrors the verify flow: the email
 * link is `${APP_URL}/auth/cancel-deletion#token=...`, the token never
 * reaches nginx, the inline script POSTs the token in the body.
 */
function renderCancelDeletionStub(req, res) {
  res.render('auth_layout', {
    partial: 'auth/cancel_deletion_stub',
    pageTitle: (res.locals.t ? res.locals.t('auth.cancel_deletion_title') : 'Cancel account deletion') + ' | JOURNEYWAYS',
  });
}

/**
 * POST /auth/cancel-deletion (token form)
 * Consumes the cancel-deletion token from the email-link stub. Doesn't issue
 * a JWT (the user demonstrated possession of the token, not knowledge of the
 * password); redirects to login with a success notice and lets them sign in
 * normally.
 */
async function consumeCancelDeletionToken(req, res) {
  const token = req.body && typeof req.body.token === 'string' ? req.body.token.trim() : '';
  if (!token) {
    return res.redirect('/auth/login?error=missing_token');
  }
  const user = await userModel.findByDeletionCancelToken(token);
  if (!user) {
    return res.redirect('/auth/login?error=invalid_or_expired_token');
  }
  const cleared = await userModel.cancelDeletion(user.id);
  if (!cleared) {
    return res.redirect('/auth/login?error=invalid_or_expired_token');
  }
  const eventId = crypto.randomUUID();
  logger.info('account_deletion_cancelled', { event_id: eventId, user_id: user.id, source: 'email_link' });

  res.redirect('/auth/login?success=deletion_cancelled');
}

/**
 * GET /dashboard - Renders the game portal with user's active rooms.
 * @param {import('express').Request} req - req.user from authenticateJWT
 * @param {import('express').Response} res
 */
/**
 * GET /auth/reaffirm-consent
 * Renders the consent re-acceptance page for a logged-in user whose stored
 * policy versions are stale. Reachable directly; requireCurrentConsent
 * redirects here on the gated path.
 */
async function renderReaffirmConsent(req, res) {
  if (!req.user || !req.user.id) {
    return res.redirect('/auth/login');
  }
  const latest = await consentModel.latestVersionsForUser(req.user.id);
  const tosStale = latest.tos !== policyVersions.tos.version;
  const privacyStale = latest.privacy !== policyVersions.privacy.version;
  if (!tosStale && !privacyStale) {
    return res.redirect('/auth/dashboard');
  }
  res.render('auth_layout', {
    partial: 'auth/reaffirm_consent',
    pageTitle: (res.locals.t ? res.locals.t('auth.reaffirm_consent_title') : 'Updated policies') + ' | JOURNEYWAYS',
    tosStale,
    privacyStale,
    tosVersion: policyVersions.tos.version,
    tosEffective: policyVersions.tos.effective,
    privacyVersion: policyVersions.privacy.version,
    privacyEffective: policyVersions.privacy.effective,
    error: req.query.error,
  });
}

/**
 * POST /auth/reaffirm-consent
 * Validates the agreement checkbox, writes a consent_events row for each
 * policy whose latest accepted version is stale, then redirects to /.
 * Always writes only what's actually stale so the audit trail doesn't gain
 * synthetic re-acceptance rows for policies that didn't change.
 */
async function reaffirmConsent(req, res) {
  if (!req.user || !req.user.id) {
    return res.redirect('/auth/login');
  }
  const agreed = req.body && (req.body.agree_legal === 'on' || req.body.agree_legal === true);
  if (!agreed) {
    return res.redirect('/auth/reaffirm-consent?error=required');
  }

  const latest = await consentModel.latestVersionsForUser(req.user.id);
  const ip = req.ip || null;
  const writes = [];
  if (latest.tos !== policyVersions.tos.version) {
    writes.push(consentModel.record({ userId: req.user.id, policy: 'tos', version: policyVersions.tos.version, ip }));
  }
  if (latest.privacy !== policyVersions.privacy.version) {
    writes.push(consentModel.record({ userId: req.user.id, policy: 'privacy', version: policyVersions.privacy.version, ip }));
  }
  if (writes.length > 0) {
    await Promise.all(writes);
  }
  return res.redirect('/auth/dashboard');
}

async function getDashboard(req, res) {
  const rooms = await roomModel.findRoomsByUserId(req.user.id);
  // Next upcoming scheduled session per room, fetched in one query (no N+1).
  const nextSessions = await sessionModel.nextForRoomIds(rooms.map((r) => r.id));
  // Annotate each room with current presence: total + others (excluding self,
  // since the badge is meant to answer "is anyone else there right now").
  // Snapshot at render time; live updates are a follow-up.
  const annotated = rooms.map((room) => {
    const members = presence.listRoom(room.room_code);
    const next = nextSessions[room.id] || null;
    return {
      ...room,
      online_count: members.length,
      online_members: members,
      next_session: next ? { scheduled_at: next.scheduled_at, title: next.title } : null,
    };
  });
  // Easter egg: clicking a suit dot fans out three random cards of that deck,
  // shown face up as full cards (art + all text), never the deck back. Build a
  // compact per-deck card list keyed by deck type (matches the dot's title).
  let suitDecks = {};
  let blackTotal = 0; // Countdown cards in the deck: the limit of the room form
  try {
    const lng = getRequestLanguage(req);
    const { decks } = await cardController.buildDecks(lng);
    for (const d of decks) {
      if (d.slug === 'countdown') blackTotal = d.cards.reduce((n, c) => n + (c.copies > 0 ? c.copies : 1), 0);
      suitDecks[d.type] = {
        color: d.color,
        slug: d.slug,
        cards: d.cards.map((c) => ({
          number: c.card_number || '',
          title: c.title || '',
          content: c.content || '',
          image: c.img ? { sm: c.img.sm, md: c.img.md } : null,
          alt: c.alt || '',
          author: c.show_author ? (c.author_name || '') : '',
          isText: !c.img,
        })),
      };
    }
  } catch (err) {
    logger.warn({ err }, 'dashboard suit cards unavailable; easter egg disabled');
    suitDecks = {};
  }
  res.render('dashboard', { user: req.user, rooms: annotated, error: req.query.error, suitDecks, blackTotal });
}

module.exports = {
  renderLogin,
  renderRegister,
  checkAvailability,
  register,
  login,
  getMe,
  renderVerifyStub,
  consumeVerifyToken,
  verify,
  resendVerification,
  renderForgotPassword,
  forgotPassword,
  renderResetPassword,
  resetPassword,
  logoutGet,
  logout,
  changeLanguage,
  getDashboard,
  turnstileMiddleware,
  renderDeleteAccount,
  deleteAccount,
  renderDeleteAccountScheduled,
  renderPendingDeletion,
  cancelDeletionFromSession,
  renderCancelDeletionStub,
  consumeCancelDeletionToken,
  renderReaffirmConsent,
  reaffirmConsent,
};
