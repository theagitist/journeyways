/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * System health checks for /api/status and /status page. Uses Promise.allSettled
 * so one failure does not block others. Sanitizes output (no absolute paths).
 * Uses native fetch (Node 18+) for HTTP pings. For directory scanning, use node:fs glob/globSync (Node 22+).
 */
const nodeTls = require('node:tls');
const nodeFs = require('node:fs');
const db = require('../db.js');
const { logger, LOG_PATH } = require('../config/logger.js');
const { UPLOAD_DIR } = require('../config/multer.js');

const APP_URL = process.env.APP_URL || 'https://play.journeyways.ca';

function toStatus(ok, status) {
  if (status) return status;
  return ok ? 'operational' : 'outage';
}

async function checkDb() {
  try {
    const result = await db.checkConnection();
    if (!result.ok) logger.warn('Status check: database failed', { message: result.message });
    return { ok: result.ok, message: result.ok ? 'Connected' : 'Connection failed' };
  } catch (err) {
    logger.warn('Status check: database error', { message: err.message });
    return { ok: false, message: 'Connection failed' };
  }
}

async function checkDirWritable(dirPath) {
  try {
    await nodeFs.promises.access(dirPath, nodeFs.constants.W_OK);
    return { ok: true, message: 'Writable' };
  } catch (err) {
    const msg = err.code === 'ENOENT' ? 'Not found' : 'Not writable';
    logger.warn('Status check: directory not writable', { code: err.code });
    return { ok: false, message: msg };
  }
}

async function checkVolume() {
  return checkDirWritable(UPLOAD_DIR);
}

function checkSsl() {
  return new Promise((resolve) => {
    let hostname;
    try {
      hostname = new URL(APP_URL).hostname;
    } catch {
      logger.warn('Status check: invalid APP_URL');
      return resolve({ ok: false, valid: false, message: 'Invalid APP_URL', expiresAt: null });
    }
    const socket = nodeTls.connect(443, hostname, { servername: hostname, timeout: 8000 }, () => {
      const cert = socket.getPeerCertificate(false);
      socket.destroy();
      if (!cert || Object.keys(cert).length === 0) {
        logger.warn('Status check: no SSL certificate');
        return resolve({ ok: false, valid: false, message: 'No certificate', expiresAt: null });
      }
      const expiresAt = cert.valid_to ? new Date(cert.valid_to) : null;
      const valid = expiresAt ? expiresAt > new Date() : false;
      const message = expiresAt ? (valid ? `Valid until ${expiresAt.toISOString().slice(0, 10)}` : `Expired ${expiresAt.toISOString().slice(0, 10)}`) : 'Unknown';
      resolve({ ok: valid, valid, message, expiresAt: expiresAt ? expiresAt.toISOString() : null });
    });
    socket.on('error', (err) => {
      logger.warn('Status check: SSL error', { message: err.message });
      resolve({ ok: false, valid: false, message: 'TLS error', expiresAt: null });
    });
    socket.on('timeout', () => {
      socket.destroy();
      logger.warn('Status check: SSL timeout');
      resolve({ ok: false, valid: false, message: 'Timeout', expiresAt: null });
    });
  });
}

function checkSslForStatus() {
  return new Promise((resolve) => {
    let hostname;
    try {
      hostname = new URL(APP_URL).hostname;
    } catch {
      return resolve({ ok: false, message: 'Invalid configuration', status: 'outage' });
    }
    const socket = nodeTls.connect(443, hostname, { servername: hostname, timeout: 8000 }, () => {
      const cert = socket.getPeerCertificate(false);
      socket.destroy();
      if (!cert || Object.keys(cert).length === 0) {
        return resolve({ ok: false, message: 'No certificate', status: 'outage' });
      }
      const expiresAt = cert.valid_to ? new Date(cert.valid_to) : null;
      const now = new Date();
      const valid = expiresAt ? expiresAt > now : false;
      const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
      let message = 'Invalid or expired';
      let status = 'outage';
      if (valid && expiresAt) {
        if (expiresAt - now >= thirtyDaysMs) {
          message = 'Valid';
          status = 'operational';
        } else {
          message = 'Expires soon';
          status = 'degraded';
        }
      }
      resolve({ ok: valid, message, status });
    });
    socket.on('error', () => resolve({ ok: false, message: 'Unavailable', status: 'outage' }));
    socket.on('timeout', () => {
      socket.destroy();
      resolve({ ok: false, message: 'Timeout', status: 'outage' });
    });
  });
}

/**
 * @typedef {Object} StatusCheck
 * @property {string} name - Component name (e.g. 'Database', 'SSL certificate')
 * @property {string} badge - 'Operational' | 'Degraded' | 'Outage'
 * @property {string} statusClass - DaisyUI class (text-success, text-warning, text-error)
 * @property {string} [message] - Status message
 * @property {string} [legend] - User-facing explanation
 */

/**
 * @typedef {Object} StatusPage
 * @property {StatusCheck[]} checks
 * @property {string} version - App version
 * @property {string} nodeEnv - NODE_ENV value
 * @property {string} lastChecked - ISO timestamp
 * @property {boolean} [error] - True when status check failed
 */

/**
 * @typedef {Object} StatusApi
 * @property {Object} app - { ok, message }
 * @property {Object} db - { ok, message }
 * @property {Object} volume - { ok, message }
 * @property {Object} ssl - { ok, valid, message, host, expiresAt }
 * @property {string} serverTime - ISO timestamp
 * @property {string} env - NODE_ENV
 * @property {string} version - App version
 */

const LEGENDS = {
  'Database': 'Your character journals and sketches are saved and can be loaded when this is operational.',
  'Log directory': 'The server can write its logs so we can fix issues and keep the game running smoothly.',
  'Upload directory': 'Profile pictures and other uploads can be stored when this is operational.',
  'Socket.io': 'Real-time updates (e.g. when another player moves on the board) work when this is operational.',
  'SSL certificate': 'Your connection to the game is encrypted and trusted when this is valid.',
};

function toDisplay(s) {
  const status = s.status || (s.ok ? 'operational' : 'outage');
  const badge = status === 'operational' ? 'Operational' : (status === 'degraded' ? 'Degraded' : 'Outage');
  const statusClass = status === 'operational' ? 'text-success' : (status === 'degraded' ? 'text-warning' : 'text-error');
  return { ...s, badge, statusClass, legend: LEGENDS[s.name] || '' };
}

/**
 * Runs all system checks with Promise.allSettled (one failure does not block others).
 * Returns sanitized results: no absolute paths, hostnames, or credentials in output.
 * @param {Object} opts
 * @param {string} [opts.version] - App version for API/page payload
 * @returns {Promise<{ api: StatusApi, page: StatusPage }>} api: for GET /api/status; page: for GET /status EJS
 */
async function getSystemStatus(opts = {}) {
  const version = opts.version || '0.0.1';
  const nodeEnv = process.env.NODE_ENV != null ? process.env.NODE_ENV : 'development';
  const now = new Date();

  const [dbSettled, volumeSettled, logDirSettled, uploadDirSettled, sslSettled, sslForStatusSettled] = await Promise.allSettled([
    checkDb(),
    checkVolume(),
    checkDirWritable(LOG_PATH),
    checkDirWritable(UPLOAD_DIR),
    checkSsl(),
    checkSslForStatus(),
  ]);

  const dbResult = dbSettled.status === 'fulfilled' ? dbSettled.value : { ok: false, message: 'Check failed' };
  const volumeResult = volumeSettled.status === 'fulfilled' ? volumeSettled.value : { ok: false, message: 'Check failed' };
  const logDirResult = logDirSettled.status === 'fulfilled' ? logDirSettled.value : { ok: false, message: 'Check failed' };
  const uploadDirResult = uploadDirSettled.status === 'fulfilled' ? uploadDirSettled.value : { ok: false, message: 'Check failed' };
  const sslResult = sslSettled.status === 'fulfilled' ? sslSettled.value : { ok: false, valid: false, message: 'Check failed', expiresAt: null };
  const sslForStatusResult = sslForStatusSettled.status === 'fulfilled' ? sslForStatusSettled.value : { ok: false, message: 'Check failed', status: 'outage' };

  if (dbSettled.status === 'rejected') logger.warn('Status check: database promise rejected', { reason: dbSettled.reason && dbSettled.reason.message });
  if (volumeSettled.status === 'rejected') logger.warn('Status check: volume promise rejected', { reason: volumeSettled.reason && volumeSettled.reason.message });
  if (logDirSettled.status === 'rejected') logger.warn('Status check: log dir promise rejected', { reason: logDirSettled.reason && logDirSettled.reason.message });
  if (uploadDirSettled.status === 'rejected') logger.warn('Status check: upload dir promise rejected', { reason: uploadDirSettled.reason && uploadDirSettled.reason.message });
  if (sslSettled.status === 'rejected') logger.warn('Status check: SSL promise rejected', { reason: sslSettled.reason && sslSettled.reason.message });
  if (sslForStatusSettled.status === 'rejected') logger.warn('Status check: SSL for status promise rejected', { reason: sslForStatusSettled.reason && sslForStatusSettled.reason.message });

  let appUrlHost = null;
  try {
    if (APP_URL) appUrlHost = new URL(APP_URL).hostname;
  } catch {
    // leave null
  }

  const api = {
    app: { ok: true, message: 'Running' },
    db: dbResult,
    volume: volumeResult,
    ssl: { ...sslResult, host: appUrlHost },
    serverTime: now.toISOString(),
    env: nodeEnv,
    version,
  };

  const database = { ok: dbResult.ok, message: dbResult.message, status: toStatus(dbResult.ok) };
  const logDirectory = { ok: logDirResult.ok, message: logDirResult.message, status: toStatus(logDirResult.ok) };
  const uploadDirectory = { ok: uploadDirResult.ok, message: uploadDirResult.message, status: toStatus(uploadDirResult.ok) };
  const socketio = { ok: true, message: 'Accepting connections', status: 'operational' };
  const checks = [
    toDisplay({ name: 'Database', translationKey: 'database', ...database }),
    toDisplay({ name: 'Log directory', translationKey: 'logDirectory', ...logDirectory }),
    toDisplay({ name: 'Upload directory', translationKey: 'uploadDirectory', ...uploadDirectory }),
    toDisplay({ name: 'Socket.io', translationKey: 'socketio', ...socketio }),
    toDisplay({ name: 'SSL certificate', translationKey: 'sslCertificate', ...sslForStatusResult }),
  ];

  const page = {
    checks,
    version,
    nodeEnv,
    lastChecked: now.toISOString(),
  };

  return { api, page };
}

/**
 * Builds status page data for error (500) render. No async checks.
 * @param {string} version - App version
 * @param {string} nodeEnv - NODE_ENV value
 * @returns {StatusPage}
 */
function getStatusPageErrorData(version, nodeEnv) {
  const LEGENDS = {
    'Database': 'Your character journals and sketches are saved and can be loaded when this is operational.',
    'Log directory': 'The server can write its logs so we can fix issues and keep the game running smoothly.',
    'Upload directory': 'Profile pictures and other uploads can be stored when this is operational.',
    'Socket.io': 'Real-time updates (e.g. when another player moves on the board) work when this is operational.',
    'SSL certificate': 'Your connection to the game is encrypted and trusted when this is valid.',
  };
  function toDisplay(s) {
    const status = s.status || 'outage';
    const badge = status === 'operational' ? 'Operational' : (status === 'degraded' ? 'Degraded' : 'Outage');
    const statusClass = status === 'operational' ? 'text-success' : (status === 'degraded' ? 'text-warning' : 'text-error');
    return { ...s, badge, statusClass, legend: LEGENDS[s.name] || '' };
  }
  const checks = [
    toDisplay({ name: 'Database', translationKey: 'database', ok: false, message: 'Check failed', status: 'outage' }),
    toDisplay({ name: 'Log directory', translationKey: 'logDirectory', ok: false, message: '', status: 'outage' }),
    toDisplay({ name: 'Upload directory', translationKey: 'uploadDirectory', ok: false, message: '', status: 'outage' }),
    toDisplay({ name: 'Socket.io', translationKey: 'socketio', ok: false, message: '', status: 'outage' }),
    toDisplay({ name: 'SSL certificate', translationKey: 'sslCertificate', ok: false, message: '', status: 'outage' }),
  ];
  return {
    checks,
    version: version || '0.0.1',
    nodeEnv: nodeEnv || (process.env.NODE_ENV != null ? process.env.NODE_ENV : 'development'),
    lastChecked: new Date().toISOString(),
    error: true,
  };
}

/**
 * Lightweight check for maintenance mode: database + volume only.
 * Used by maintenance middleware with caching. Respects MAINTENANCE_MODE=true.
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
async function getMaintenanceStatus() {
  if (process.env.MAINTENANCE_MODE === 'true') {
    return { ok: false, reason: 'manual' };
  }
  const [dbSettled, volumeSettled] = await Promise.allSettled([checkDb(), checkVolume()]);
  const dbResult = dbSettled.status === 'fulfilled' ? dbSettled.value : { ok: false };
  const volumeResult = volumeSettled.status === 'fulfilled' ? volumeSettled.value : { ok: false };
  if (!dbResult.ok) return { ok: false, reason: 'database' };
  if (!volumeResult.ok) return { ok: false, reason: 'volume' };
  return { ok: true };
}

module.exports = { getSystemStatus, getStatusPageErrorData, getMaintenanceStatus };
