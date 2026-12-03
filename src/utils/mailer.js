require('dotenv').config({ quiet: true });
/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Modular mail utility: Nodemailer transporter and sendEmail service.
 * Single source for app email: verification and password-reset flows use this only.
 * Uses .env: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM (known-good config).
 */
const nodemailer = require('nodemailer');
const { logger } = require('../config/logger.js');

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) {
    logger.warn('Mailer: SMTP not configured (SMTP_HOST, SMTP_USER, SMTP_PASS). Emails will not be sent.');
    return null;
  }
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT, 10),
    secure: process.env.SMTP_PORT == 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
    tls: {
      rejectUnauthorized: true,
    },
  });
  transporter.verify((err, success) => {
    if (err) {
      logger.error('Mailer: SMTP connection verification failed', { message: err.message });
    } else {
      logger.info('Mailer: SMTP connection healthy.');
    }
  });
  return transporter;
}

/**
 * Send an email. For now accepts raw html; later you can plug in EJS by
 * resolving template name + context to html (e.g. research onboarding).
 *
 * @param {Object} opts
 * @param {string} opts.to - Recipient address
 * @param {string} opts.subject - Subject line
 * @param {string} [opts.html] - HTML body (use for now)
 * @param {string} [opts.text] - Plain-text fallback
 * @param {Object} [opts.context] - Data for future EJS templates (ignored when using html)
 * @param {string} [opts.template] - Reserved: future EJS template name (e.g. 'research_onboarding')
 * @returns {Promise<{ messageId?: string, error?: Error }>}
 */
async function sendEmail({ to, subject, html, text, context, template }) {
  // Test runs create fake @test.journeyways.ca users; real sends hard-bounce and hurt the ZeptoMail sender score.
  if (process.env.VITEST) return { messageId: 'test-suppressed' };
  const transport = getTransporter();
  if (!transport) {
    const err = new Error('SMTP not configured');
    logger.warn('Mailer: sendEmail skipped', { reason: err.message });
    return { error: err };
  }

  // Future: if (template) html = await renderEjs(template, context);
  const mailOptions = {
    from: process.env.SMTP_FROM || 'noreply@journeyways.ca',
    to,
    subject,
  };
  if (html) mailOptions.html = html;
  if (text) mailOptions.text = text;
  if (!mailOptions.html && !mailOptions.text) mailOptions.text = '(No content)';

  try {
    const info = await transport.sendMail(mailOptions);
    logger.info('Mailer: message sent', { messageId: info.messageId });
    return { messageId: info.messageId };
  } catch (err) {
    logger.error('Mailer: send failed', { message: err.message, code: err.code });
    return { error: err };
  }
}

module.exports = {
  getTransporter,
  sendEmail,
};
