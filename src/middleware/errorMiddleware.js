/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Centralized error handler. Logs with Winston; renders localized 404/500 pages or error.ejs.
 * Operational errors (AppError) use the specific message; others use a neutral status-based message.
 */
const { logger } = require('../config/logger.js');
const { i18next } = require('../config/i18n.js');
const { validateLanguage } = require('../utils/url.js');

const STATUS_MESSAGES = {
  400: 'The request could not be understood.',
  401: 'Authentication is required.',
  403: 'Access is not allowed.',
  404: 'The requested resource was not found.',
  500: 'An unexpected interruption occurred.',
};

function getMessageForStatus(statusCode) {
  return STATUS_MESSAGES[statusCode] || STATUS_MESSAGES[500];
}

function getLanguage(req) {
  const raw = req.language || req.lng || (req.headers && req.headers['accept-language'] && req.headers['accept-language'].split(',')[0].split('-')[0]) || 'en';
  return validateLanguage(String(raw).toLowerCase());
}

function getT(req) {
  if (req.t && typeof req.t === 'function') return req.t;
  const lng = getLanguage(req);
  return (key) => (key ? i18next.t(key, { lng }) : '');
}

/**
 * Express error-handling middleware. Use after all routes. Logs the error and renders a localized error view.
 * @param {Error} err
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function errorHandler(err, req, res, next) {
  const statusCode = typeof err.statusCode === 'number' ? err.statusCode : 500;
  const method = req.method;
  const url = req.originalUrl || req.url;

  let message;
  if (err.isOperational && err.message) {
    if (err.i18nKey) {
      const t = getT(req);
      message = t(err.i18nKey, { defaultValue: err.message, ...(err.i18nOpts || {}) });
    } else {
      message = err.message;
    }
  } else {
    message = getMessageForStatus(statusCode);
    const logMessage = `${method} ${url} - ${err.message || err}`;
    const traced = new Error(logMessage);
    traced.cause = err;
    traced.statusCode = statusCode;
    Error.captureStackTrace(traced, errorHandler);
    const meta = { stack: traced.stack };
    if (err.stack) meta.originalStack = err.stack;
    // Do not attach req.body or req to meta, may contain passwords; logger redacts PII but we avoid logging body entirely.
    logger.error(logMessage, meta);
  }

  res.status(statusCode);

  // 404/500 use auth_layout with error partials; layout provides the max-w-md container.
  if (statusCode === 404) {
    res.locals.language = getLanguage(req);
    res.locals.t = getT(req);
    return res.status(404).render('auth_layout', {
      partial: 'errors/404',
      pageTitle: res.locals.t('errors.404_title') + ' | JOURNEYWAYS',
      language: res.locals.language,
    });
  }
  if (statusCode === 500) {
    res.locals.language = getLanguage(req);
    res.locals.t = getT(req);
    return res.status(500).render('auth_layout', {
      partial: 'errors/500',
      pageTitle: res.locals.t('errors.500_title') + ' | JOURNEYWAYS',
      language: res.locals.language,
    });
  }

  // Stack traces and file paths are never sent to the client; they live only
  // in the structured logs above. The error.ejs view receives the user-safe
  // message and the status code only.
  const t = getT(req);
  res.render('error', { statusCode, message, t });
}

module.exports = { errorHandler };
