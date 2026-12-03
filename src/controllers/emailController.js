/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Email controller: verification and recovery flows using sendEmail, EJS templates, and i18next.
 * Uses ONLY the transporter via src/utils/mailer.js (sendEmail). No local nodemailer or createTransport.
 */
const path = require('node:path');
const ejs = require('ejs');
const { sendEmail } = require('../utils/mailer.js');
const { i18next } = require('../config/i18n.js');
const { validateLanguage } = require('../utils/url.js');

const APP_URL = process.env.APP_URL || 'https://play.journeyways.ca';
const EMAILS_VIEWS_PATH = path.join(__dirname, '..', '..', 'views', 'emails');

/**
 * Get translator for a given language.
 * @param {string} [lng] - Language code (en, fr, es). Default 'en'.
 * @returns {(key: string, opts?: object) => string}
 */
function getT(lng = 'en') {
  const lang = validateLanguage(lng);
  return (key, opts) => (key ? i18next.t(key, { lng: lang, ...opts }) : '');
}

/**
 * Get a (key, fallback) helper that returns the translation only when i18next
 * resolves the key, or the fallback otherwise (i18next returns the key on a
 * miss). Mirrors res.locals.tt for in-request rendering. Email templates
 * reference `tt(...)` so this MUST be passed into every ejs.renderFile call
 * for emails or rendering throws ReferenceError at the first key lookup.
 *
 * @param {(key: string, opts?: object) => string} t - underlying translator
 * @returns {(key: string, fallback?: string) => string}
 */
function getTT(t) {
  return (key, fallback = '') => {
    const out = t(key);
    return (out && out !== key) ? out : fallback;
  };
}

/**
 * Sends the Welcome / verification email with the verification link.
 * Renders views/emails/verify-email.ejs inside views/emails/layout.ejs.
 * @param {Object} user - User object with at least .email; optionally .username
 * @param {string} token - Verification token for the link
 * @param {Object} [options] - Optional { lng } for locale (default 'en')
 * @returns {Promise<{ messageId?: string, error?: Error }>}
 */
async function sendVerificationEmail(user, token, options = {}) {
  const lng = options.lng || 'en';
  const to = typeof user === 'string' ? user : (user && user.email);
  if (!to) return { error: new Error('No recipient email') };

  // Token rides in the URL fragment, not the path. Browsers don't send the
  // fragment to the server, so the recipient's click no longer writes a
  // single-use verification token into nginx access logs. The /auth/verify
  // GET handler renders a CSP-nonced stub that reads `location.hash` and
  // POSTs the token in the body, where it's consumed by /auth/verify POST.
  const link = `${APP_URL}/auth/verify#token=${token}`;
  const t = getT(lng);
  const subject = t('email.verify_subject');
  const text = t('email.verify_text', { link });
  return renderAndSendEmail('verify-email.ejs', { link, token, user }, { subject, lng, to, text });
}

/**
 * Sends the password reset email with a link to set a new password.
 * Renders views/emails/reset-password.ejs inside views/emails/layout.ejs; sends via mailer.js.
 * @param {Object} user - User object with at least .email; optionally .username
 * @param {string} token - Reset token for the link
 * @param {Object} [options] - Optional { lng } for locale (default 'en')
 * @returns {Promise<{ messageId?: string, error?: Error }>}
 */
async function sendPasswordResetEmail(user, token, options = {}) {
  const lng = options.lng || 'en';
  const to = typeof user === 'string' ? user : (user && user.email);
  if (!to) return { error: new Error('No recipient email') };

  const link = `${APP_URL}/auth/reset-password?token=${encodeURIComponent(token)}`;
  const t = getT(lng);
  const subject = t('email.reset_subject');
  const text = t('email.reset_text', { link });
  return renderAndSendEmail('reset-password.ejs', { link, token, user }, { subject, lng, to, text });
}

/**
 * Renders a body partial inside the shared email layout and sends it.
 * Shared by every outgoing email (verification, reset, deletion lifecycle):
 * each provides its template, payload, and pre-translated subject/text.
 * @param {string} bodyTemplate - filename in views/emails (no path)
 * @param {Object} payload - context for the body partial
 * @param {string} subject
 * @param {string} lng - locale ('en'|'fr'|'es')
 * @param {string} to - recipient
 * @param {string} text - plaintext alternative
 * @returns {Promise<{messageId?: string, error?: Error}>}
 */
async function renderAndSendEmail(bodyTemplate, payload, { subject, lng, to, text }) {
  const t = getT(lng);
  const tt = getTT(t);
  let bodyHtml;
  let html;
  try {
    bodyHtml = await ejs.renderFile(path.join(EMAILS_VIEWS_PATH, bodyTemplate), { t, tt, ...payload });
    html = await ejs.renderFile(path.join(EMAILS_VIEWS_PATH, 'layout.ejs'), { body: bodyHtml, t, tt, subject, language: lng });
  } catch (err) {
    return { error: err };
  }
  return sendEmail({ to, subject, html, text });
}

/**
 * Builds a sender for a deletion-lifecycle email that carries a cancel link
 * (initiated, midway, final warning). They differ only in template and i18n
 * keys, so each is one call to this factory.
 * @param {string} template - body partial filename in views/emails
 * @param {string} subjectKey - i18n key for the subject
 * @param {string} textKey - i18n key for the plaintext body (gets { date, link })
 * @returns {(user, cancelToken, pendingDeleteAt, options?) => Promise<{messageId?: string, error?: Error}>}
 */
function makeCancelableDeletionSender(template, subjectKey, textKey) {
  return async function (user, cancelToken, pendingDeleteAt, options = {}) {
    const lng = options.lng || 'en';
    const to = typeof user === 'string' ? user : (user && user.email);
    if (!to) return { error: new Error('No recipient email') };
    const t = getT(lng);
    const cancelLink = `${APP_URL}/auth/cancel-deletion#token=${cancelToken}`;
    const scheduledDate = formatDate(pendingDeleteAt, lng);
    const subject = t(subjectKey);
    const text = t(textKey, { date: scheduledDate, link: cancelLink });
    return renderAndSendEmail(template, { user, cancelLink, scheduledDate }, { subject, lng, to, text });
  };
}

// Email #1 of 4: sent immediately on delete-account submit (cancel link in fragment).
const sendDeletionInitiatedEmail = makeCancelableDeletionSender(
  'deletion-initiated.ejs', 'email.deletion_initiated_subject', 'email.deletion_initiated_text');

// Email #2 of 4: day-15 midway reminder. Sent by the reaper.
const sendDeletionMidwayEmail = makeCancelableDeletionSender(
  'deletion-midway.ejs', 'email.deletion_midway_subject', 'email.deletion_midway_text');

// Email #3 of 4: day-27 final warning. Sent by the reaper 3 days before purge.
const sendDeletionWarningEmail = makeCancelableDeletionSender(
  'deletion-final-warning.ejs', 'email.deletion_warning_subject', 'email.deletion_warning_text');

/**
 * Email #4 of 4: deletion completed. Sent by the reaper just before the row
 * is hard-deleted (no cancel link; nothing to cancel).
 */
async function sendDeletionCompletedEmail(user, options = {}) {
  const lng = options.lng || 'en';
  const t = getT(lng);
  const to = typeof user === 'string' ? user : (user && user.email);
  if (!to) return { error: new Error('No recipient email') };
  const subject = t('email.deletion_completed_subject');
  const text = t('email.deletion_completed_text');
  return renderAndSendEmail('deletion-completed.ejs',
    { user },
    { subject, lng, to, text });
}

/**
 * Locale-aware date formatter for email bodies. Falls back to ISO short form
 * if the locale is unsupported.
 */
function formatDate(date, lng) {
  if (!date) return '';
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const locale = lng === 'fr' ? 'fr-FR' : lng === 'es' ? 'es-ES' : 'en-US';
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

const INVITE_LANGS = ['en', 'fr', 'es'];

/**
 * Builds one localized invite section for the room-invite template.
 * @param {string} lng
 * @param {'existing'|'new'} mode
 * @param {{ roomName: string, inviterName: string, acceptUrl: string, registerUrl: string }} ctx
 */
function buildInviteSection(lng, mode, ctx) {
  const t = getT(lng);
  return {
    lang: lng,
    heading: t('email.room_invite_heading'),
    body: t(mode === 'existing' ? 'email.room_invite_body_existing' : 'email.room_invite_body_new', {
      inviter: ctx.inviterName,
      room: ctx.roomName,
    }),
    joinLabel: t('email.room_invite_join'),
    acceptUrl: ctx.acceptUrl,
    registerNote: mode === 'new' ? t('email.room_invite_register_note') : '',
    registerLabel: mode === 'new' ? t('email.room_invite_register') : '',
    registerUrl: mode === 'new' ? ctx.registerUrl : '',
  };
}

/**
 * Sends a room invitation email.
 *  - mode 'existing': a single section in the recipient's preferred language,
 *    with a "Join the room" link.
 *  - mode 'new': a multilingual email (English, français, español) with a note
 *    at the top that localized versions follow, since we do not yet know the
 *    person's language. Includes a "create your account" link plus the join link.
 *
 * @param {{ to: string, mode: 'existing'|'new', roomName: string, inviterName: string, acceptUrl: string, registerUrl: string, lng?: string }} args
 * @returns {Promise<{ messageId?: string, error?: Error }>}
 */
async function sendRoomInviteEmail({ to, mode, roomName, inviterName, acceptUrl, registerUrl, lng = 'en' }) {
  if (!to) return { error: new Error('No recipient email') };
  const ctx = { roomName, inviterName, acceptUrl, registerUrl };

  let sections;
  let subject;
  let topNote = '';
  let layoutLng;
  if (mode === 'existing') {
    const useLng = INVITE_LANGS.includes(lng) ? lng : 'en';
    sections = [buildInviteSection(useLng, 'existing', ctx)];
    subject = getT(useLng)('email.room_invite_subject', { room: roomName });
    layoutLng = useLng;
  } else {
    sections = INVITE_LANGS.map((l) => buildInviteSection(l, 'new', ctx));
    // Trilingual subject and a short note that localized versions follow.
    subject = INVITE_LANGS.map((l) => getT(l)('email.room_invite_subject', { room: roomName })).join(' / ');
    topNote = INVITE_LANGS.map((l) => getT(l)('email.room_invite_multilang_note')).join(' · ');
    layoutLng = 'en';
  }

  const t = getT(layoutLng);
  const tt = getTT(t);
  let bodyHtml;
  let html;
  try {
    bodyHtml = await ejs.renderFile(path.join(EMAILS_VIEWS_PATH, 'room-invite.ejs'), { sections, topNote, tt });
    html = await ejs.renderFile(path.join(EMAILS_VIEWS_PATH, 'layout.ejs'), { body: bodyHtml, t, tt, subject, language: layoutLng });
  } catch (err) {
    return { error: err };
  }
  return sendEmail({ to, subject, html });
}

module.exports = {
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendDeletionInitiatedEmail,
  sendDeletionMidwayEmail,
  sendDeletionWarningEmail,
  sendDeletionCompletedEmail,
  sendRoomInviteEmail,
  getT,
};
