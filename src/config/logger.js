/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Winston logger: console (with colors) + daily-rotating error and combined logs under LOG_PATH.
 * Creates the log directory if it doesn't exist.
 * PII redaction: sensitive keys are replaced with [REDACTED] in all outputs.
 * No highWaterMark overrides. Node 22's increased stream defaults are used.
 */
const path = require('node:path');
const fs = require('node:fs');
const winston = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');

const LOG_PATH = process.env.LOG_PATH || path.join(__dirname, '..', '..', 'logs');

/** Keys whose values must never appear in logs (case-insensitive match). */
const PII_BLACKLIST = ['password', 'token', 'verification_token', 'password_hash'];
const PII_BLACKLIST_LOWER = PII_BLACKLIST.map((k) => k.toLowerCase());

/**
 * Recursively redact blacklisted keys in an object. Mutates in place so symbol keys and
 * winston internals are preserved. Arrays are traversed; elements are redacted in place where applicable.
 */
function redactPII(obj) {
  if (obj === null || typeof obj !== 'object') {
    return;
  }
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      const v = obj[i];
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
        redactPII(v);
      }
    }
    return;
  }
  for (const k of Object.keys(obj)) {
    const keyLower = k.toLowerCase();
    if (PII_BLACKLIST_LOWER.some((bl) => keyLower === bl)) {
      obj[k] = '[REDACTED]';
    } else {
      const v = obj[k];
      if (v !== null && typeof v === 'object') {
        redactPII(v);
      }
    }
  }
}

const redactFormat = winston.format((info) => {
  redactPII(info);
  return info;
});

const logFormat = winston.format.printf(({ level, message, timestamp, ...meta }) => {
  const metaStr = Object.keys(meta).length ? ' ' + JSON.stringify(meta) : '';
  return `[${timestamp}] [${level.toUpperCase()}]: ${message}${metaStr}`;
});

const timestampFormat = winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' });

const baseFormat = winston.format.combine(redactFormat(), timestampFormat, logFormat);

const logger = winston.createLogger({
  level: 'info',
  format: baseFormat,
  defaultMeta: {},
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        redactFormat(),
        winston.format.colorize(),
        timestampFormat,
        logFormat
      ),
    }),
    new DailyRotateFile({
      dirname: LOG_PATH,
      filename: 'error-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      level: 'error',
      maxFiles: '14d',
      maxSize: '20m',
      format: baseFormat,
    }),
    new DailyRotateFile({
      dirname: LOG_PATH,
      filename: 'combined-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      level: 'info',
      maxFiles: '14d',
      maxSize: '20m',
      format: baseFormat,
    }),
  ],
});

module.exports = { logger, LOG_PATH };
